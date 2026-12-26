// Exports and backups (step 6, part 3). This file holds the full export of a
// workspace, the snoozes of the monthly reminder, and the Backups page.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, deviceWord, error, loadKeyed, screenState} from '../util.ts';
import type {Result} from '../../tallybound.ts';
import {checkWords, localDay, wsName} from '../words.ts';
import {sticker} from '../stickers.ts';
import {saveFile} from '../views.ts';
import {AUTO_EVERY, AUTO_TO} from '../../content.ts';
import {save} from './settings.ts';
import * as readers from '../../check.ts';

const back = html`<a class="back" href="/settings"><ib-icon name="back"></ib-icon>Settings</a>`;
/**
 * Show a day in short form, for example "7 Dec".
 *
 * @param d - The day, as "YYYY-MM-DD".
 * @returns The day in short form.
 */
const shortDay = (d: string) =>
  new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
  });
/**
 * Show a time in short form: the day, the hour and the minute.
 *
 * @param ms - The time, in milliseconds.
 * @returns The time in short form.
 */
const when = (ms: number) =>
  new Date(ms).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

/**
 * The state of the export and backup pages: the export status, and the status
 * of the saved copy. Each status has the key that it loaded for.
 */
type BackupsState = {
  key?: string;
  s?: Result<'exportStatus'>;
  copy: {key?: string; c?: Result<'savedCopy'>};
};
const state = screenState<BackupsState>(() => ({copy: {}}));

/**
 * Show a day in short form, for example "7 Dec".
 *
 * @param ms - The time, or `null`.
 * @returns The day, or "" if there is no time.
 */
const dayOf = (ms: number | null): string =>
  ms
    ? new Date(ms).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
      })
    : '';

/**
 * Load the export status of the workspace.
 *
 * If the load fails, the page does not show an error.
 *
 * @param app - The app.
 * @returns The last status that loaded, or `undefined` if no status loaded yet.
 */
function load(app: App): Result<'exportStatus'> | undefined {
  const v = state(app);
  loadKeyed(
    app,
    v,
    app.current,
    () => call('exportStatus', app.current, localDay()),
    x => {
      v.s = x;
    },
    true
  );
  return v.s;
}

/**
 * Tell the state of the export reminder, in words.
 *
 * @param s - The export status.
 * @returns The words, for example "On".
 */
const remindWords = (s: Result<'exportStatus'>) =>
  !s.reminded
    ? 'Tallybound reminds only earners'
    : s.allOff
      ? 'Off for all your workspaces'
      : s.off
        ? 'Off for you'
        : s.until && s.until > Date.now()
          ? `Snoozed until ${when(s.until)}`
          : 'On';

/**
 * Open the "Snooze until…" sheet (20a). The user selects a date and a time.
 *
 * @param app - The app.
 */
function snoozeSheet(app: App): void {
  const later = new Date(Date.now() + 86_400_000);
  const f = {date: localDay(later), time: '10:00'};
  /**
   * Snooze the reminder until the selected time.
   *
   * @returns The result of `app.run`.
   */
  const go = () =>
    app.run(async () => {
      const until = new Date(`${f.date}T${f.time}`).getTime();
      if (!(until > Date.now()))
        throw new Error('Pick a time that is not in the past');
      await call('setExportRemind', app.current, until);
      app.closeSheet();
      app.generation++;
    });
  app.openSheet(
    () => html`<h2 class="title small">Snooze until</h2>
    <div class="group"><label class="field"><span>Date</span><input type="date" .value=${f.date} min=${localDay()} @input=${(
      e: Event
    ) => {
      f.date = readers.fieldValue(e.target);
    }}></label>
      <label class="field"><span>Time</span><input type="time" .value=${f.time} @input=${(
        e: Event
      ) => {
        f.time = readers.fieldValue(e.target);
      }}></label></div>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy} @click=${go}>Snooze</button></div>`
  );
}

/**
 * Snooze the export reminder, turn it off, or turn it on again.
 *
 * @param app - The app.
 * @param v - The end of the snooze, "off", or `null` to turn it on again.
 * @returns The result of `save`.
 */
const setRemind = (app: App, v: number | 'off' | null) =>
  save(app, async () => {
    await call('setExportRemind', app.current, v);
    app.generation++;
  });

/**
 * Show the Export page of the workspace.
 *
 * @param app - The app.
 * @returns The page.
 */
export function exportPage(app: App): TemplateResult {
  const s = load(app);
  const name = wsName(app.workspace);
  /**
   * Make an export of a kind, and give it to the browser to save.
   *
   * @param kind - "csv", "json" or "db".
   * @returns The result of `app.run`.
   */
  const make = (kind: 'csv' | 'json' | 'db') =>
    app.run(async () => {
      saveFile(await call('exportData', app.current, kind, localDay()));
      app.generation++;
    });
  /**
   * Make the button for one kind of export.
   *
   * @param k - The kind.
   * @param icon - The name of the icon.
   * @param label - The label of the button.
   * @param help - The text below the label.
   * @returns The button.
   */
  const kind = (
    k: 'csv' | 'json' | 'db',
    icon: string,
    label: string,
    help: string
  ) => html`<button class="item" ?disabled=${app.busy} @click=${() => make(k)}><span class="ico neutral"><ib-icon name=${icon}></ib-icon></span>
    <span><span class="what">${label}</span><span class="meta">${help}</span></span><span></span></button>`;
  const due = s?.due;
  return html`${back}<h1 class="title">Export ${name}${s?.backedUp ? sticker('backed_up', `export-${app.current}`) : nothing}</h1>
    <p class="lede">${s?.last ? `Last export ${shortDay(s.last.day)}, by ${s.last.byName}` : 'Not exported yet'}</p>
    ${
      due
        ? html`<div class="notice info"><i></i><p>This month's reminder: an export keeps a copy of ${name} where you choose.</p></div>
      <div class="viewbar"><button class="pill quiet" @click=${() => setRemind(app, Date.now() + 7 * 86_400_000)}>Snooze a week</button>
        <button class="pill quiet" @click=${() => snoozeSheet(app)}>Snooze until…</button>
        <button class="pill quiet" @click=${() => setRemind(app, 'off')}>Do not remind me again</button></div>`
        : nothing
    }
    <div class="list kinds">
      ${kind('csv', 'in', 'CSV files', 'In a zip: entries, accounts, budget heads, months, and the entries as Import reads them')}
      ${kind('json', 'swap', 'JSON', 'Every record as you can see it, with its history')}
      ${kind('db', 'lock', 'A database file', 'Plain tables for any SQL tool. No keys, no history')}</div>
    <p class="note">Made on this ${deviceWord()} from what you can see. Only a note that you made one goes to the server, sealed like everything else.</p>
    ${error(app.error)}`;
}

/**
 * Show the part for the saved copy (step 7, 7a, and 2a and 3a of round 2).
 *
 * All the members see it. Earners and spenders can check it.
 *
 * @param app - The app.
 * @returns The part. It is empty until the status loads.
 */
function savedCopy(app: App): TemplateResult {
  const v = state(app).copy;
  loadKeyed(
    app,
    v,
    app.current,
    () => call('savedCopy', app.current),
    x => {
      v.c = x;
    },
    true
  );
  const c = v.c;
  if (!c) return html``;
  /** Start the check of the workspace. If the start fails, show the error. */
  const check = () =>
    void call('checkWorkspace', app.current).catch((e: unknown) => {
      app.error = e instanceof Error ? e.message : String(e);
      app.requestUpdate();
    });
  const server = c.unknown
    ? 'Not known while offline'
    : c.latest
      ? `Up to ${dayOf(c.latest.madeAt) || `change ${c.latest.seq.toLocaleString('en-GB')}`}${c.latest.maker ? `, made by ${c.latest.maker}` : ''}`
      : 'None yet';
  const mine = c.startedFrom
    ? `Started from the one of ${dayOf(c.startedFrom.madeAt) || `change ${c.startedFrom.seq.toLocaleString('en-GB')}`}`
    : 'Built from the log';
  return html`<p class="day">Saved copy</p>
    <div class="group">
      <div class="kv"><span>On the server</span><span>${server}</span></div>
      <div class="kv"><span>This ${deviceWord()}'s copy</span><span>${mine}</span></div>
      ${c.mayCheck ? html`<div class="kv"><span>Last checked</span><span>${c.checked ? `${dayOf(c.checked.at)}: ${c.checked.result === 'matched' ? 'it was the same as the log' : 'it was different from the log'}` : 'Not yet'}</span></div>` : nothing}
    </div>
    ${
      c.checking
        ? html`<div class="notice info"><i></i><p>${checkWords(wsName(app.workspace), c.checking)}</p><button class="link" @click=${() => call('stopCheck', app.current)}>Stop</button></div>`
        : c.mayCheck
          ? html`<div class="actions left"><button class="link" ?disabled=${!app.online} @click=${check}>Check this workspace</button></div>`
          : nothing
    }
    <p class="help">With a saved copy, a new device does not have to replay all the changes. Each earner's and spender's device uploads one a week, sealed like everything else.${c.mayCheck ? ` A check replays the whole log and compares${c.monthly ? `. This ${deviceWord()} also does it once a month` : ''}.` : ''}</p>`;
}

/**
 * Show the Backups page.
 *
 * @param app - The app.
 * @returns The page.
 */
export function backupsPage(app: App): TemplateResult {
  const s = load(app);
  if (!s) return html`${back}<h1 class="title">Backups</h1>${error(app.error)}`;
  /**
   * Make a select box for a setting of the automated exports.
   *
   * @param label - The label of the box.
   * @param list - The values.
   * @param words - The text for each value.
   * @param val - The selected value.
   * @param on - The function that saves a new value.
   * @param ok - True if the user can change the setting.
   * @returns The select box.
   */
  const pick = (
    label: string,
    list: string[],
    words: Record<string, string>,
    val: string,
    on: (x: string) => void,
    ok: boolean
  ) => html`<label class="field"><span>${label}</span>
    <select ?disabled=${!ok || !app.online} @change=${(e: Event) => on(readers.elementOf(e.target, HTMLSelectElement).value)}>${list.map(k => html`<option value=${k} ?selected=${k === val}>${words[k]}</option>`)}</select></label>`;
  const EVERY: Record<string, string> = {
    off: 'Off',
    week: 'Every week',
    month: 'Every month',
  };
  const TO: Record<string, string> = {
    download: 'A download',
    folder: 'A cloud folder',
    bucket: 'The off-site copy',
  };
  /**
   * Show the settings of the automated exports, for the workspace or the user.
   *
   * @param mine - True for the settings of the user.
   * @param x - The settings: how frequently, and to which place.
   * @param ok - True if the user can change them.
   * @returns The settings.
   */
  const auto = (
    mine: boolean,
    x: {every: string; to: string},
    ok: boolean
  ) => html`<div class="group">
    ${pick(
      'Every',
      AUTO_EVERY,
      EVERY,
      x.every,
      every =>
        void save(app, async () => {
          await call('setAutoExport', app.current, {...x, every}, mine);
          app.generation++;
        }),
      ok
    )}
    ${pick(
      'To',
      AUTO_TO,
      TO,
      x.to,
      to =>
        void save(app, async () => {
          await call('setAutoExport', app.current, {...x, to}, mine);
          app.generation++;
        }),
      ok
    )}</div>`;
  const off = s.off || (s.until && s.until > Date.now());
  return html`${back}<h1 class="title">Backups${s.backedUp ? sticker('backed_up', `backups-${app.current}`) : nothing}</h1>
    <div class="group">
      <div class="kv"><span>Export reminder</span><span>${remindWords(s)}</span></div>
      <div class="kv"><span>Last export</span><span>${s.last ? `${shortDay(s.last.day)}, by ${s.last.byName}` : 'None yet'}</span></div>
      ${s.mine && s.last?.by !== undefined && s.mine !== s.last.day ? html`<div class="kv"><span>Your last export</span><span>${shortDay(s.mine)}</span></div>` : nothing}
      <div class="kv"><a class="link" href="/settings/export">Export now</a></div>
    </div>
    ${
      s.reminded && !s.allOff
        ? html`<div class="actions left">${
            off
              ? html`<button class="link" @click=${() => setRemind(app, null)}>Start the reminder again</button>`
              : html`<button class="link" @click=${() => setRemind(app, 'off')}>Do not remind me again</button>`
          }</div>`
        : nothing
    }
    <p class="help">On each month's first day, to its earners, until someone exports it. You can stop the reminders for all your workspaces in Settings, Reminders.</p>
    ${savedCopy(app)}
    <p class="day">Automated exports</p>
    <div class="notice quiet"><i></i><p>Not available now: a later version adds this. Tallybound keeps what you set here.</p></div>
    <p class="sub-h">For ${wsName(app.workspace)}</p>
    ${auto(false, s.auto, s.mayAuto)}
    ${s.mayAuto ? nothing : html`<p class="help">Set by its earners.</p>`}
    <p class="sub-h">Yours</p>
    ${auto(true, s.myAuto, true)}
    ${error(app.error)}`;
}
