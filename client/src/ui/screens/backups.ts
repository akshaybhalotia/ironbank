// Exports and backups (step 6, part 3): a workspace's whole export, the monthly reminder's snoozes, and Backups.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, deviceWord, error, loadKeyed, screenState} from '../util.ts';
import type {Result} from '../../ironbank.ts';
import {checkWords, localDay, wsName} from '../words.ts';
import {sticker} from '../stickers.ts';
import {saveFile} from '../views.ts';
import {AUTO_EVERY, AUTO_TO} from '../../content.ts';
import {save} from './settings.ts';
import * as readers from '../../check.ts';

const back = html`<a class="back" href="/settings"><ib-icon name="back"></ib-icon>Settings</a>`;
const shortDay = (d: string) =>
  new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
  });
const when = (ms: number) =>
  new Date(ms).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

/** Exports' and backups' state: the export status, and the saved copy's, each with the key it was loaded for. */
type BackupsState = {
  key?: string;
  s?: Result<'exportStatus'>;
  copy: {key?: string; c?: Result<'savedCopy'>};
};
const state = screenState<BackupsState>(() => ({copy: {}}));

/**
 * A day, short: "7 Dec"; nothing without one.
 *
 * @param ms - The time, or null.
 * @returns The day, or "".
 */
const dayOf = (ms: number | null): string =>
  ms
    ? new Date(ms).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
      })
    : '';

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

const remindWords = (s: Result<'exportStatus'>) =>
  !s.reminded
    ? 'Only earners are reminded'
    : s.allOff
      ? 'Off for all your workspaces'
      : s.off
        ? 'Off for you'
        : s.until && s.until > Date.now()
          ? `Snoozed until ${when(s.until)}`
          : 'On';

// "Snooze until…" (20a): a date and a time.
function snoozeSheet(app: App): void {
  const later = new Date(Date.now() + 86_400_000);
  const f = {date: localDay(later), time: '10:00'};
  const go = () =>
    app.run(async () => {
      const until = new Date(`${f.date}T${f.time}`).getTime();
      if (!(until > Date.now()))
        throw new Error("Pick a time that hasn't passed");
      await call('setExportRemind', app.current, until);
      app.closeSheet();
      app.generation++;
    });
  app.openSheet(
    () => html`<h2 class="title small">Snooze until</h2>
    <div class="group"><label class="field"><span>Date</span><input type="date" .value=${f.date} min=${localDay()} @input=${(
      e: Event
    ) => {
      f.date = readers.elementOf(e.target, HTMLInputElement).value;
    }}></label>
      <label class="field"><span>Time</span><input type="time" .value=${f.time} @input=${(
        e: Event
      ) => {
        f.time = readers.elementOf(e.target, HTMLInputElement).value;
      }}></label></div>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy} @click=${go}>Snooze</button></div>`
  );
}

const setRemind = (app: App, v: number | 'off' | null) =>
  save(app, async () => {
    await call('setExportRemind', app.current, v);
    app.generation++;
  });

export function exportPage(app: App): TemplateResult {
  const s = load(app);
  const name = wsName(app.workspace);
  const make = (kind: 'csv' | 'json' | 'db') =>
    app.run(async () => {
      saveFile(await call('exportData', app.current, kind, localDay()));
      app.generation++;
    });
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
        <button class="pill quiet" @click=${() => setRemind(app, 'off')}>Don't remind me again</button></div>`
        : nothing
    }
    <div class="list kinds">
      ${kind('csv', 'in', 'CSV files', 'In a zip: entries, accounts, budget heads, months, and the entries as Import reads them')}
      ${kind('json', 'swap', 'JSON', 'Every record as you can see it, with its history')}
      ${kind('db', 'lock', 'A database file', 'Plain tables for any SQL tool; no keys, no history')}</div>
    <p class="note">Made on this ${deviceWord()} from what you can see. Only a note that you made one goes to the server, sealed like everything else.</p>
    ${error(app.error)}`;
}

// The saved copy (step 7, 7a; 2a and 3a, round 2): everyone sees it; earners and spenders can check it.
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
  const check = () =>
    void call('checkWorkspace', app.current).catch((e: unknown) => {
      app.error = e instanceof Error ? e.message : String(e);
      app.requestUpdate();
    });
  const server = c.unknown
    ? "Can't tell while offline"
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
      ${c.mayCheck ? html`<div class="kv"><span>Last checked</span><span>${c.checked ? `${dayOf(c.checked.at)}: ${c.checked.result === 'matched' ? 'it matched the log' : "it didn't match the log"}` : 'Not yet'}</span></div>` : nothing}
    </div>
    ${
      c.checking
        ? html`<div class="notice info"><i></i><p>${checkWords(wsName(app.workspace), c.checking)}</p><button class="link" @click=${() => call('stopCheck', app.current)}>Stop</button></div>`
        : c.mayCheck
          ? html`<div class="actions left"><button class="link" ?disabled=${!app.online} @click=${check}>Check this workspace</button></div>`
          : nothing
    }
    <p class="help">A saved copy lets a new device start without replaying every change. Each earner's and spender's device uploads one a week, sealed like everything else.${c.mayCheck ? ` Checking replays the whole log and compares${c.monthly ? `; this ${deviceWord()} also does it once a month` : ''}.` : ''}</p>`;
}

export function backupsPage(app: App): TemplateResult {
  const s = load(app);
  if (!s) return html`${back}<h1 class="title">Backups</h1>${error(app.error)}`;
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
              ? html`<button class="link" @click=${() => setRemind(app, null)}>Turn the reminder back on</button>`
              : html`<button class="link" @click=${() => setRemind(app, 'off')}>Don't remind me again</button>`
          }</div>`
        : nothing
    }
    <p class="help">On each month's first day, to its earners, until someone exports it. All your workspaces' reminders can be turned off in Settings, Reminders.</p>
    ${savedCopy(app)}
    <p class="day">Automated exports</p>
    <div class="notice quiet"><i></i><p>Not yet: comes in a later version. What you set here is kept.</p></div>
    <p class="sub-h">For ${wsName(app.workspace)}</p>
    ${auto(false, s.auto, s.mayAuto)}
    ${s.mayAuto ? nothing : html`<p class="help">Set by its earners.</p>`}
    <p class="sub-h">Yours</p>
    ${auto(true, s.myAuto, true)}
    ${error(app.error)}`;
}
