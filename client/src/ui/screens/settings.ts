// Settings: the workspace, appearance, this device, signing in, keeping data safe, and signing out.
import {html, nothing, type TemplateResult} from 'lit';
import {live} from 'lit/directives/live.js';
import type {App} from '../app.ts';
import {ACCENTS, DEFAULT_ACCENT} from '../colours.ts';
import {
  call,
  copyText,
  day,
  deviceName,
  deviceWord,
  error,
  loadOnce,
  saved,
  screenState,
} from '../util.ts';
import type {Result} from '../../ironbank.ts';
import {strength} from '../lazy.ts';
import {makePasskey, passkeysWork} from '../passkey.ts';
import {signOut} from './sheets.ts';
import {type PushState, pushState, turnOff, turnOn} from '../push.ts';
import {codeGroups, wsName} from '../words.ts';
import {may} from './entries.ts';
import {NAME_MAX} from '../../content.ts';
import {
  checksOn,
  hasList,
  type Kept,
  lastWarned,
  setChecks,
  thisVersion,
} from '../updates.ts';
import * as readers from '../../check.ts';

/** Your reminders: the time, and the kinds turned off. */
type Reminders = {at: string; off: string[]};
/** Settings' state: what each part loaded, reminders not yet saved, and the recovery code's sheet. */
type SettingsState = {
  loaded?: number;
  devices?: Result<'devices'>;
  push?: PushState;
  passkeys?: Result<'passkeys'>;
  stickersOn?: boolean;
  remind?: Reminders;
  remindUnsaved?: Partial<Reminders>;
  remindSaves?: number;
  version?: Kept | 'none';
  codeSheet?: {copied?: boolean; saved?: boolean};
};
const state = screenState<SettingsState>(() => ({}));

/**
 * Read a form's text field.
 *
 * @param form - The form's values.
 * @param name - The field's name.
 * @returns What's typed in it.
 */
const field = (form: FormData, name: string): string =>
  readers.str(form.get(name), name);

const REMINDER_KINDS: Array<[kind: string, label: string, help: string]> = [
  ['waiting', 'Waiting for you', 'On its day, an entry that asks first.'],
  [
    'day_before',
    'The day before',
    'An entry that posts by itself, the day before it does.',
  ],
  [
    'emi',
    'EMIs due',
    '3 days before and on the day, for a loan no repeating EMI pays.',
  ],
  [
    'card',
    'Cards due',
    '3 days before and on the day, until the statement is paid.',
  ],
  [
    'export',
    'Export reminder',
    "On each workspace's month's first day, until someone exports it.",
  ],
];

// A setting waits for any action still running, rather than being dropped by app.run while it's busy.
export async function save(
  app: App,
  fn: () => Promise<unknown>
): Promise<boolean> {
  app.waiting++;
  app.requestUpdate();
  try {
    while (app.busy) await new Promise(r => setTimeout(r, 50));
  } finally {
    app.waiting--;
  }
  return app.run(fn);
}

// Theme and accent are per device, kept in this browser.
export function applyAppearance(): void {
  const root = document.documentElement;
  const theme = saved.get('theme');
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  else delete root.dataset.theme;
  root.dataset.accent = saved.get('accent') ?? DEFAULT_ACCENT;
}

export function settings(app: App): TemplateResult {
  const w = app.workspace;
  const accent = saved.get('accent') ?? DEFAULT_ACCENT;
  const theme = saved.get('theme') ?? 'system';
  const setTheme = (t: string) => {
    saved.set('theme', t === 'system' ? null : t);
    applyAppearance();
    app.requestUpdate();
  };
  const setAccent = (a: string) => {
    saved.set('accent', a);
    applyAppearance();
    app.requestUpdate();
  };
  const v = state(app);
  loadOnce(v, app, () => {
    void call('devices').then(
      d => {
        v.devices = d;
        app.requestUpdate();
      },
      () => {}
    );
    void pushState().then(p => {
      v.push = p;
      app.requestUpdate();
    });
    void call('passkeys').then(
      p => {
        v.passkeys = p;
        app.requestUpdate();
      },
      () => {}
    );
    void call('stickersOn').then(
      on => {
        v.stickersOn = on;
        app.requestUpdate();
      },
      () => {}
    );
    void call('reminderPrefs').then(
      r => {
        v.remind = {...r, ...v.remindUnsaved};
        app.requestUpdate();
      },
      () => {}
    );
    void thisVersion().then(k => {
      v.version = k ?? 'none';
      app.requestUpdate();
    });
  });
  // Reminders (step 4, part 4): your time and a switch per kind, on your personal workspace's record (4a), so on every device.
  // Shown at once and kept over reloads until saved; each save sends all of them as they are by its turn.
  // A refused one reloads what's saved, and live puts the controls back.
  const setRemind = async (change: (r: Reminders) => Partial<Reminders>) => {
    if (!v.remind) return;
    const p = change(v.remind);
    const next = {...v.remind, ...p};
    v.remindUnsaved = {...v.remindUnsaved, ...p};
    v.remind = next;
    v.remindSaves = (v.remindSaves ?? 0) + 1;
    app.requestUpdate();
    const ok = await save(app, () => {
      const r = v.remind ?? next;
      return call('setReminderPrefs', {at: r.at, off: r.off});
    });
    v.remindSaves = (v.remindSaves ?? 1) - 1;
    if (v.remindSaves === 0 || !ok) v.remindUnsaved = undefined;
    if (!ok) v.loaded = undefined;
    app.requestUpdate();
  };
  const remind = v.remind;
  // The user's, on their personal workspace's record, so it reaches all their devices (1a).
  // Shown as saved only once it is: a refused or skipped write puts the switch back.
  const setStickers = async (box: HTMLInputElement) => {
    const on = box.checked;
    if (
      !(await save(app, async () => {
        await call('setStickers', on);
        v.stickersOn = on;
      }))
    )
      box.checked = !!v.stickersOn;
  };
  return html`<h1 class="title">Settings</h1>
    ${
      w?.kind === 'household'
        ? html`<p class="day">${wsName(w)}</p>
      <div class="group">
        <div class="kv"><span>Name</span>${may(app, 'workspace', 'update') ? html`<button class="link" @click=${() => renameSheet(app)}>${wsName(w)}</button>` : html`<span>${wsName(w)}</span>`}</div>
        <div class="kv"><span>Members</span><a class="link" href="/members">See all</a></div>
      </div>`
        : nothing
    }
    ${
      w
        ? html`<div class="group"><div class="kv"><span>Repeating</span><a class="link" href="/repeating">See all</a></div>
      <div class="kv"><span>Export</span><a class="link" href="/settings/export">CSV, JSON or a database</a></div>
      <div class="kv"><span>Backups</span><a class="link" href="/settings/backups">The reminder and automated exports</a></div></div>`
        : nothing
    }
    <p class="day">Appearance</p>
    <div class="group">
      <div class="kv"><span>Light or dark</span>
        <div class="seg" role="radiogroup" aria-label="Light or dark">${[
          ['system', 'System'],
          ['light', 'Light'],
          ['dark', 'Dark'],
        ].map(
          ([id, label]) =>
            html`<label><input type="radio" name="theme" .checked=${theme === id} @change=${() => setTheme(id)}><span>${label}</span></label>`
        )}</div></div>
      <div class="field"><span>Colour</span>
        <div class="swatches stack" role="radiogroup" aria-label="Accent colour">${ACCENTS.map(
          ([id, name]) =>
            html`<label class="sw" data-accent=${id} title=${name}><input type="radio" name="accent" aria-label=${name} .checked=${accent === id} @change=${() => setAccent(id)}><i></i></label>`
        )}</div>
        <p class="help">${ACCENTS.find(([id]) => id === accent)?.[1]}. Used for buttons, links and highlights. Category colours don't change.</p></div>
      ${
        v.stickersOn === undefined
          ? nothing
          : html`<div class="field"><label class="field switch"><span>Stickers</span><input type="checkbox" role="switch" .checked=${v.stickersOn} @change=${(e: Event) => void setStickers(readers.elementOf(e.target, HTMLInputElement))}><i></i></label>
        <p class="help">Small celebrations, like On track and Goal reached. Stamps such as Balanced and Over stay either way.</p></div>`
      }
    </div>
    ${
      remind
        ? html`<p class="day">Reminders</p>
    <div class="group">
      <label class="field"><span>Time</span><input type="time" aria-label="Reminder time" .value=${live(remind.at)} ?disabled=${!app.online}
        @change=${(e: Event) => {
          const at = readers.elementOf(e.target, HTMLInputElement).value;
          if (/^\d\d:\d\d$/.test(at)) void setRemind(() => ({at}));
        }}></label>
      ${REMINDER_KINDS.map(
        ([
          k,
          label,
          help,
        ]) => html`<div class="field"><label class="field switch"><span>${label}</span><input type="checkbox" role="switch" aria-label=${label}
          .checked=${live(!remind.off.includes(k))} ?disabled=${!app.online}
          @change=${(e: Event) => {
            const on = readers.elementOf(e.target, HTMLInputElement).checked;
            void setRemind(r => ({
              off: on
                ? r.off.filter(x => x !== k)
                : [...new Set([...r.off, k])],
            }));
          }}></label>
        <p class="help">${help}</p></div>`
      )}
    </div>
    <p class="help">The same on all your devices. Notifications must be on for this ${deviceWord()} to get them.</p>`
        : nothing
    }
    <p class="day">This ${deviceWord()}</p>
    <div class="group">
      <div class="kv"><span>App lock</span><a class="link" href="/settings/lock">${saved.get('lock') ? 'On' : 'Off'}</a></div>
      <div class="kv"><span>Notifications</span>${notifications(app)}</div>
      <div class="kv"><span>Signed-in devices</span><a class="link" href="/settings/devices">${v.devices ? v.devices.filter(d => !d.unfinished).length : 'See all'}</a></div>
    </div>
    <p class="help">Alerts say only that someone is waiting to join one of your households. They never include names or amounts.</p>
    ${about(app)}
    <p class="day">Signing in</p>
    <div class="group">
      <div class="kv"><span>Username</span><span>${app.me?.username}</span></div>
      <div class="kv"><span>Password</span><button class="link" @click=${() => passwordSheet(app, false)}>Change</button></div>
      ${(v.passkeys ?? []).map(p => html`<div class="kv"><span class="with-icon"><ib-icon name="key"></ib-icon>${p.name}</span><span class="dim">Added ${day(Date.parse(p.created_at))}</span></div>`)}
      ${passkeysWork() ? html`<div class="kv"><button class="link" ?disabled=${app.busy} @click=${() => addPasskey(app)}>Add a passkey</button></div>` : nothing}
    </div>
    <p class="help">A passkey signs you in. To open your data on a new device, you'll still approve it from another device or use your recovery code.</p>
    <p class="day">Keeping your data safe</p>
    <div class="group">
      <div class="kv"><span>Recovery code</span><span class="acts"><button class="link" @click=${() => showCode(app, false)}>View</button> <button class="link" @click=${() => showCode(app, true)}>Replace</button></span></div>
    </div>
    ${error(app.error)}
    <button class="pill quiet wide" ?disabled=${app.busy} @click=${() => signOut(app)}>Sign out of this ${deviceWord()}</button>
    <p class="note">Anything not yet synced is sent first. Then what's saved on this ${deviceWord()} is erased; everything synced stays on the server.</p>`;
}

// This version, as checked when the device moved onto it, and the switch for checking updates (README, "Checking the
// app's updates"). Each device's own: the server can't turn it off.
function about(app: App): TemplateResult {
  const k = state(app).version;
  const kept = k && k !== 'none' ? k : null;
  const c = kept?.check ?? null;
  const line = !hasList()
    ? 'Not checked: this build has no list of releases'
    : c?.state === 'release'
      ? `ironbank ${c.version}: a published release, checked ${day(Date.parse(kept?.at ?? ''))}`
      : c?.state === 'not-release'
        ? "A build that isn't a published release"
        : c?.state === 'unchecked'
          ? "Not checked: the list of releases couldn't be reached"
          : 'Not checked';
  const warned = lastWarned();
  return html`<p class="day">About</p>
    <div class="group">
      <div class="kv"><span>This version</span><span class="dim">${k === undefined ? '…' : line}</span></div>
      ${
        hasList()
          ? html`<div class="field"><label class="field switch"><span>Check updates</span><input type="checkbox" role="switch" .checked=${checksOn()}
        @change=${(e: Event) => {
          setChecks(readers.elementOf(e.target, HTMLInputElement).checked);
          app.requestUpdate();
        }}><i></i></label>
        <p class="help">Before moving to a new version, this ${deviceWord()} checks it's a published ironbank release, against the list each release adds to.${warned ? ` On ${day(Date.parse(warned))}, an update wasn't one.` : ''}</p></div>`
          : nothing
      }
    </div>`;
}

function addPasskey(app: App): void {
  void app.run(async () => {
    const credential = await makePasskey(
      await call('passkeyOptions', 'register')
    );
    await call('addPasskey', credential, deviceName());
    state(app).passkeys = await call('passkeys');
  }, 'Adding a passkey needs your password.');
}

// Whether this device gets alerts: on, off, blocked in the browser, or not offered here (an iPhone before Home Screen).
function notifications(app: App): TemplateResult {
  const v = state(app);
  const set = (on: boolean) =>
    app.run(async () => {
      await (on ? turnOn() : turnOff());
      v.push = on ? 'on' : 'off';
    });
  if (v.push === 'on')
    return html`<span class="acts"><span>On</span><button class="link" ?disabled=${app.busy} @click=${() => set(false)}>Turn off</button></span>`;
  if (v.push === 'off')
    return html`<button class="link" ?disabled=${app.busy} @click=${() => set(true)}>Turn on</button>`;
  if (v.push === 'blocked')
    return html`<span class="dim">Blocked in this browser</span>`;
  return html`<span class="dim">${/iPhone|iPad/.test(navigator.userAgent) ? 'Add ironbank to your Home Screen first' : 'Not in this browser'}</span>`;
}

function renameSheet(app: App): void {
  app.openSheet(() => {
    const submit = (e: SubmitEvent) => {
      e.preventDefault();
      const name = field(
        new FormData(readers.elementOf(e.target, HTMLFormElement)),
        'name'
      ).trim();
      void app.run(async () => {
        if (!name) throw new Error('Give it a name');
        await call('renameWorkspace', app.current, name);
        app.closeSheet();
      });
    };
    return html`<h2 class="title small">Rename ${wsName(app.workspace)}</h2>
      <form @submit=${submit} novalidate>
        <div class="group"><label class="field"><span>Name</span><input name="name" maxlength=${NAME_MAX} required .value=${wsName(app.workspace)}></label></div>
        <p class="help">Only its members' devices can read the name.</p>
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Save</button></div>
      </form>`;
  });
}

// A new password: from Settings, or after unlocking when a reset link set one that doesn't unlock data yet.
export function passwordSheet(app: App, again: boolean): void {
  const v: {typed?: string; strength?: Awaited<ReturnType<typeof strength>>} =
    {};
  app.openSheet(() => {
    const check = async (e: Event) => {
      const value = readers.elementOf(e.target, HTMLInputElement).value;
      v.typed = value;
      const s = value ? await strength(value) : undefined;
      if (v.typed === value) {
        v.strength = s;
        app.requestUpdate();
      }
    };
    const submit = (e: SubmitEvent) => {
      e.preventDefault();
      const password = field(
        new FormData(readers.elementOf(e.target, HTMLFormElement)),
        'password'
      );
      void app.run(async () => {
        if (!(await strength(password)).strong)
          throw new Error(
            'That password is too easy to guess. Add another word or two'
          );
        await call('changePassword', password);
        app.closeSheet();
      }, 'Changing your password needs your current one.');
    };
    const s = v.strength;
    return html`<h2 class="title small">${again ? 'Set your password again' : 'Change your password'}</h2>
      ${again ? html`<p class="dim">The reset link's password signs you in, but can't unlock your data. Set it again now, and it will.</p>` : nothing}
      <form @submit=${submit} novalidate>
        <div class="group"><label class="field"><span>New password</span><input name="password" type="password" autocomplete="new-password" required @input=${check}>
          ${s ? html`<span class="meter ${s.strong ? '' : 'weak'}" aria-hidden="true">${[0, 1, 2, 3].map(i => html`<i class=${i < Math.max(1, s.score) ? 'on' : ''}></i>`)}</span><span class="strength" role="status">${s.line}</span>` : nothing}</label></div>
        <p class="help">It never leaves this ${deviceWord()}, and nobody can reset it and open your data.</p>
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>${again ? 'Later' : 'Cancel'}</button><button class="pill" ?disabled=${app.busy}>Save password</button></div>
      </form>`;
  });
}

// The recovery code: shown after a password check, or replaced by a new one that must be saved.
function showCode(app: App, replace: boolean): void {
  void app.run(
    async () => {
      const code = await call(replace ? 'replaceRecoveryCode' : 'recoveryCode');
      app.openSheet(() =>
        codeSheet(
          app,
          code,
          replace ? 'Your new recovery code' : 'Your recovery code',
          replace
        )
      );
    },
    replace
      ? 'Replacing your recovery code needs your password.'
      : 'Viewing your recovery code needs your password.'
  );
}

export function codeSheet(
  app: App,
  code: string,
  title: string,
  mustSave: boolean
): TemplateResult {
  const st = state(app);
  const v = (st.codeSheet ??= {});
  return html`<h2 class="title small">${title}</h2>
    <p class="dim">${mustSave ? "The old one no longer works. Save this one where you'd look if you lost every device." : 'If you forget your password and have no other device, this code is the only way back to your data.'}</p>
    <div class="code" aria-label="Recovery code">${codeGroups(code).map((g, i) => html`<b>${g}<small>${i + 1}</small></b>`)}</div>
    <div class="actions"><button class="pill quiet" @click=${() => copyText(v, app, code)}>${v.copied ? 'Copied' : 'Copy'}</button></div>
    ${
      mustSave
        ? html`<label class="check stack"><input type="checkbox" @change=${(
            e: Event
          ) => {
            v.saved = readers.elementOf(e.target, HTMLInputElement).checked;
            app.requestUpdate();
          }}><i></i><span>I've saved it somewhere safe</span></label>`
        : nothing
    }
    <div class="actions"><button class="pill" ?disabled=${mustSave && !v.saved} @click=${() => {
      st.codeSheet = undefined;
      app.closeSheet();
    }}>Done</button></div>`;
}
