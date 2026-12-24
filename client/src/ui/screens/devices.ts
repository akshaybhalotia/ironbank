// Signed-in devices: approving a new one (by typed code, or from a scanned link at /pair), signing one out,
// reporting one lost, and finishing either if it stopped partway.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, day, error, loadOnce, screenState, sentence} from '../util.ts';
import type {Result} from '../../ironbank.ts';
import {deviceIcon as icon, lastUsed, since} from '../words.ts';
import {codeSheet} from './settings.ts';
import * as readers from '../../check.ts';

/** A signed-in device, as the engine lists it. */
type Device = Result<'devices'>[number];
/** The screens' state: the devices, and a scanned link with the device it names. */
type DevicesState = {
  loaded?: number;
  devices?: Device[];
  link?: string;
  name?: string;
  done?: string;
};
const state = screenState<DevicesState>(() => ({}));

export function devices(app: App): TemplateResult {
  const v = state(app);
  loadOnce(v, app, () => void load(app));
  const list = v.devices ?? [];
  return html`<div class="head-row">
      <div><h1 class="title">Signed-in devices</h1><p class="lede">Everywhere you're signed in as ${app.me?.username}</p></div>
      <button class="pill" @click=${() => approveByCode(app)}>Approve a new device</button>
    </div>
    <div class="list stack">${list.map(d => row(app, d))}</div>
    ${error(app.error)}`;
}

async function load(app: App): Promise<void> {
  try {
    state(app).devices = await call('devices');
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

function row(app: App, d: Device): TemplateResult {
  const meta =
    d.unfinished === 'lost'
      ? html`<span class="meta error-text">Reported lost. Not finished yet</span>`
      : d.unfinished
        ? html`<span class="meta error-text">Signing out didn't finish</span>`
        : d.unlisted
          ? html`<span class="meta error-text">In your workspaces' records, but the server didn't list it. If it isn't yours, report it lost</span>`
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

function signOutDevice(app: App, d: Device): void {
  void app.run(async () => {
    await call('revokeDevice', d.id, false);
    await load(app);
  }, 'Signing a device out needs your password.');
}

function reportLost(app: App, d: Device): void {
  app.openSheet(() => {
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
      }, 'Reporting a device lost needs your password.');
    };
    return html`<h2 class="title small">Report ${d.name} lost?</h2>
      <p>It's signed out at once. Your keys are replaced, and every workspace you're in gets new keys, so it can't read anything added from now on.</p>
      <p class="dim">What it saved before stays on it. Your other devices will ask you to unlock them again, and you'll get a new recovery code.</p>
      <form @submit=${submit} novalidate>
        <div class="group"><label class="field"><span>Your password, to lock your new keys</span><input name="password" type="password" autocomplete="current-password" required autofocus></label></div>
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill danger" ?disabled=${app.busy}>${app.busy ? 'Replacing keys…' : 'Report lost and replace keys'}</button></div>
      </form>`;
  });
}

// --- approving a new device ----------------------------------------------------------------------------------------

const CODE_CHARS = 24; // a 15-byte pairing code, in Crockford base32

export function approveByCode(app: App): void {
  const v: {code?: string; name?: string; done?: string; error?: string} = {};
  const typed = async (e: Event) => {
    const code = readers.elementOf(e.target, HTMLInputElement).value;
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
  const approve = (e: SubmitEvent) => {
    e.preventDefault();
    void app.run(async () => {
      v.done = await call('approveDevice', v.code ?? '');
      void load(app);
    }, 'Approving a new device needs your password.');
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
        <p class="help">Approving gives it your key. It can then read everything you can, in every workspace.</p>
        ${error(v.error ?? app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel <kbd>Esc</kbd></button><button class="pill" ?disabled=${!v.name || app.busy}>Approve <kbd>Enter</kbd></button></div>
      </form>`
  );
}

// Opened by scanning the new device's QR code: /pair#<secret>.<key>.
export function approveScanned(app: App): TemplateResult {
  const v = state(app);
  if (!v.link) {
    v.link = location.href;
    history.replaceState(null, '', '/pair'); // the secret isn't left in the address bar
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
  const approve = () =>
    app.run(async () => {
      v.done = await call('approveDevice', v.link ?? '');
    }, 'Approving a new device needs your password.');
  return html`<h1 class="title">Approve a new device?</h1>
    ${v.name ? html`<div class="list stack"><div class="item"><span class="face device"><ib-icon name=${icon(v.name)}></ib-icon></span><span><span class="what">${v.name}</span><span class="meta">Signed in as ${app.me?.username}</span></span><span></span></div></div>` : nothing}
    <p>Approving gives it your key: it can then read everything you can, in every workspace.</p>
    <p class="dim">Only approve a device you're holding or can see. If you didn't just sign in somewhere, don't approve it, and change your password.</p>
    ${error(app.error)}
    <button class="pill wide" ?disabled=${!v.name || app.busy} @click=${approve}>Approve</button>
    <a class="pill quiet wide" href="/">Don't approve</a>`;
}
