// The Settings screen. It has parts for the workspace, the appearance, this
// device, the sign-in, the safety of the data, and the sign-out.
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
import type {Result} from '../../tallybound.ts';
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

/** The reminders of the user: the time, and the kinds that are off. */
type Reminders = {at: string; off: string[]};
/**
 * The state of Settings. It holds the data that each part loaded, and the
 * reminders that the app did not save yet. It also holds the sheet of the
 * recovery code.
 */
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
 * Read a text field of a form.
 *
 * @param form - The values of the form.
 * @param name - The name of the field.
 * @returns The text in the field.
 * @throws Malformed if the form does not have text for the name.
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
    '3 days before and on the day, until you pay the statement.',
  ],
  [
    'export',
    'Export reminder',
    "On each workspace's month's first day, until someone exports it.",
  ],
];

/**
 * Save a setting after the action that runs now is complete.
 *
 * The setting waits for an action that still runs. If it does not wait,
 * `app.run` drops the setting while the app is busy.
 *
 * @param app - The app.
 * @param fn - The function that saves the setting.
 * @returns The result of `app.run`: true if the save worked.
 */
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

/**
 * Apply the theme and the accent color of this device to the page.
 *
 * Each device has its own theme and accent. This browser keeps them.
 */
export function applyAppearance(): void {
  const root = document.documentElement;
  const theme = saved.get('theme');
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  else delete root.dataset.theme;
  root.dataset.accent = saved.get('accent') ?? DEFAULT_ACCENT;
}

/**
 * Show the Settings screen.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function settings(app: App): TemplateResult {
  const w = app.workspace;
  const accent = saved.get('accent') ?? DEFAULT_ACCENT;
  const theme = saved.get('theme') ?? 'system';
  /**
   * Keep the theme on this device, and show it.
   *
   * @param t - "system", "light" or "dark".
   */
  const setTheme = (t: string) => {
    saved.set('theme', t === 'system' ? null : t);
    applyAppearance();
    app.requestUpdate();
  };
  /**
   * Keep the accent color on this device, and show it.
   *
   * @param a - The ID of the accent.
   */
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
  /**
   * Change the reminders, and save them (step 4, part 4).
   *
   * The reminders are the time of the user and a switch for each kind. They
   * are on the record of the personal workspace of the user (4a). Thus they
   * are the same on all devices.
   *
   * The screen shows a change immediately. The change stays when the screen
   * loads again, until the save is complete. Each save sends all the reminders
   * as they are at the time when the save runs. If the app refuses a save, the
   * screen loads the saved reminders again. Then `live` puts the controls back.
   *
   * @param change - The function that gives the change from the reminders.
   */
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
  /**
   * Turn the stickers on or off for the user.
   *
   * The setting is on the record of the personal workspace of the user. Thus
   * it goes to all the devices of the user (1a). The screen shows the setting
   * as saved only after the save is complete. If the app refuses or skips the
   * save, the switch goes back.
   *
   * @param box - The switch.
   */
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
      <div class="field"><span>Color</span>
        <div class="swatches stack" role="radiogroup" aria-label="Accent color">${ACCENTS.map(
          ([id, name]) =>
            html`<label class="sw" data-accent=${id} title=${name}><input type="radio" name="accent" aria-label=${name} .checked=${accent === id} @change=${() => setAccent(id)}><i></i></label>`
        )}</div>
        <p class="help">${ACCENTS.find(([id]) => id === accent)?.[1]}. Used for buttons, links and highlights. Category colors do not change.</p></div>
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
          const at = readers.fieldValue(e.target);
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
    <p class="help">Alerts say only that someone asked to join one of your households. They never include names or amounts.</p>
    ${about(app)}
    <p class="day">Signing in</p>
    <div class="group">
      <div class="kv"><span>Username</span><span>${app.me?.username}</span></div>
      <div class="kv"><span>Password</span><button class="link" @click=${() => passwordSheet(app, false)}>Change</button></div>
      ${(v.passkeys ?? []).map(p => html`<div class="kv"><span class="with-icon"><ib-icon name="key"></ib-icon>${p.name}</span><span class="dim">Added ${day(Date.parse(p.created_at))}</span></div>`)}
      ${passkeysWork() ? html`<div class="kv"><button class="link" ?disabled=${app.busy} @click=${() => addPasskey(app)}>Add a passkey</button></div>` : nothing}
    </div>
    <p class="help">A passkey signs you in. To open your data on a new device, you must approve it from another device or use your recovery code.</p>
    <p class="day">Keeping your data safe</p>
    <div class="group">
      <div class="kv"><span>Recovery code</span><span class="acts"><button class="link" @click=${() => showCode(app, false)}>View</button> <button class="link" @click=${() => showCode(app, true)}>Replace</button></span></div>
    </div>
    ${error(app.error)}
    <button class="pill quiet wide" ?disabled=${app.busy} @click=${() => signOut(app)}>Sign out of this ${deviceWord()}</button>
    <p class="note">First, Tallybound sends anything that is not synced. Then it erases the data on this ${deviceWord()}. Everything that is synced stays on the server.</p>`;
}

/**
 * Show the About part of Settings.
 *
 * It shows this version, with the check from the time when the device moved
 * to it, and a link to the user guide (/docs/). It also shows the switch for
 * the check of updates (README, "Checking the app's updates"). Each device has
 * its own switch. The server cannot turn it off.
 *
 * @param app - The app.
 * @returns The About part.
 */
function about(app: App): TemplateResult {
  const k = state(app).version;
  const kept = k && k !== 'none' ? k : null;
  const c = kept?.check ?? null;
  const line = !hasList()
    ? 'Not checked: this build has no list of releases'
    : c?.state === 'release'
      ? `Tallybound ${c.version}: a published release, checked ${day(Date.parse(kept?.at ?? ''))}`
      : c?.state === 'not-release'
        ? 'A build that is not a published release'
        : c?.state === 'unchecked'
          ? 'Not checked: Tallybound could not get the list of releases'
          : 'Not checked';
  const warned = lastWarned();
  return html`<p class="day">About</p>
    <div class="group">
      <div class="kv"><span>This version</span><span class="dim">${k === undefined ? '…' : line}</span></div>
      <div class="kv"><span>User guide</span><a class="link" href="/docs/" target="_blank" rel="noopener">How to use tallybound</a></div>
      ${
        hasList()
          ? html`<div class="field"><label class="field switch"><span>Check updates</span><input type="checkbox" role="switch" .checked=${checksOn()}
        @change=${(e: Event) => {
          setChecks(readers.elementOf(e.target, HTMLInputElement).checked);
          app.requestUpdate();
        }}><i></i></label>
        <p class="help">Before this ${deviceWord()} moves to a new version, it makes sure that the version is a published Tallybound release. It checks the list that each release adds to.${warned ? ` On ${day(Date.parse(warned))}, an update was not a published release.` : ''}</p></div>`
          : nothing
      }
    </div>`;
}

/**
 * Add a passkey for the sign-in, after the password.
 *
 * @param app - The app.
 */
function addPasskey(app: App): void {
  void app.run(async () => {
    const credential = await makePasskey(
      await call('passkeyOptions', 'register')
    );
    await call('addPasskey', credential, deviceName());
    state(app).passkeys = await call('passkeys');
  }, 'Type your password to add a passkey.');
}

/**
 * Show if this device gets notifications.
 *
 * The state is on, off, blocked in the browser, or not available here (an
 * iPhone before the user adds the app to the Home Screen).
 *
 * @param app - The app.
 * @returns The state, with a button to change it if the user can change it.
 */
function notifications(app: App): TemplateResult {
  const v = state(app);
  /**
   * Turn the notifications of this device on or off.
   *
   * @param on - True to turn them on, false to turn them off.
   * @returns The result of `app.run`.
   */
  const set = (on: boolean) =>
    app.run(async () => {
      await (on ? turnOn() : turnOff());
      v.push = on ? 'on' : 'off';
    });
  if (v.push === 'on')
    return html`<span class="acts"><span>On</span><button class="link" ?disabled=${app.busy} @click=${() => set(false)}>Stop</button></span>`;
  if (v.push === 'off')
    return html`<button class="link" ?disabled=${app.busy} @click=${() => set(true)}>Start</button>`;
  if (v.push === 'blocked')
    return html`<span class="dim">Blocked in this browser</span>`;
  return html`<span class="dim">${/iPhone|iPad/.test(navigator.userAgent) ? 'Add Tallybound to your Home Screen first' : 'Not in this browser'}</span>`;
}

/**
 * Open the sheet that changes the name of the workspace.
 *
 * @param app - The app.
 */
function renameSheet(app: App): void {
  app.openSheet(() => {
    /**
     * Check the name, and then save it.
     *
     * @param e - The submit event.
     * @throws Malformed if the target of the event is not a form.
     */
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

/**
 * Open the sheet for a new password.
 *
 * The sheet opens from Settings. It also opens after an unlock, when a reset
 * link set a password that does not unlock the data yet.
 *
 * @param app - The app.
 * @param again - True for the second case, after a reset link.
 */
export function passwordSheet(app: App, again: boolean): void {
  const v: {typed?: string; strength?: Awaited<ReturnType<typeof strength>>} =
    {};
  app.openSheet(() => {
    /**
     * Show the strength of the password that the user types.
     *
     * The function shows the strength only if the text did not change while
     * the check ran.
     *
     * @param e - The input event.
     * @throws Malformed if the target of the event is not a form field.
     */
    const check = async (e: Event) => {
      const value = readers.fieldValue(e.target);
      v.typed = value;
      const s = value ? await strength(value) : undefined;
      if (v.typed === value) {
        v.strength = s;
        app.requestUpdate();
      }
    };
    /**
     * Check the strength of the new password, and then change the password.
     *
     * @param e - The submit event.
     * @throws Malformed if the target of the event is not a form.
     */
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
      }, 'Type your current password to change it.');
    };
    const s = v.strength;
    return html`<h2 class="title small">${again ? 'Set your password again' : 'Change your password'}</h2>
      ${again ? html`<p class="dim">The password from the reset link signs you in, but it cannot unlock your data. Set your password again now so that it can.</p>` : nothing}
      <form @submit=${submit} novalidate>
        <div class="group"><label class="field"><span>New password</span><input name="password" type="password" autocomplete="new-password" required @input=${check}>
          ${s ? html`<span class="meter ${s.strong ? '' : 'weak'}" aria-hidden="true">${[0, 1, 2, 3].map(i => html`<i class=${i < Math.max(1, s.score) ? 'on' : ''}></i>`)}</span><span class="strength" role="status">${s.line}</span>` : nothing}</label></div>
        <p class="help">It never leaves this ${deviceWord()}, and nobody can reset it and open your data.</p>
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>${again ? 'Later' : 'Cancel'}</button><button class="pill" ?disabled=${app.busy}>Save password</button></div>
      </form>`;
  });
}

/**
 * Show the recovery code after a check of the password, or replace it.
 *
 * The user must save a new code.
 *
 * @param app - The app.
 * @param replace - True to replace the code with a new code.
 */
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
      ? 'Type your password to replace your recovery code.'
      : 'Type your password to see your recovery code.'
  );
}

/**
 * Show the sheet that shows a recovery code.
 *
 * @param app - The app.
 * @param code - The recovery code.
 * @param title - The heading of the sheet.
 * @param mustSave - True if the user must tell that they saved the code before
 *   they can select Done.
 * @returns The sheet.
 */
export function codeSheet(
  app: App,
  code: string,
  title: string,
  mustSave: boolean
): TemplateResult {
  const st = state(app);
  const v = (st.codeSheet ??= {});
  return html`<h2 class="title small">${title}</h2>
    <p class="dim">${mustSave ? 'The old one no longer works. Save this one where you would look if you lost all your devices.' : 'If you forget your password and have no other device, this code is the only way back to your data.'}</p>
    <div class="code" aria-label="Recovery code">${codeGroups(code).map((g, i) => html`<b>${g}<small>${i + 1}</small></b>`)}</div>
    <div class="actions"><button class="pill quiet" @click=${() => copyText(v, app, code)}>${v.copied ? 'Copied' : 'Copy'}</button></div>
    ${
      mustSave
        ? html`<label class="check stack"><input type="checkbox" @change=${(
            e: Event
          ) => {
            v.saved = readers.elementOf(e.target, HTMLInputElement).checked;
            app.requestUpdate();
          }}><i></i><span>I saved it in a safe place</span></label>`
        : nothing
    }
    <div class="actions"><button class="pill" ?disabled=${mustSave && !v.saved} @click=${() => {
      st.codeSheet = undefined;
      app.closeSheet();
    }}>Done</button></div>`;
}
