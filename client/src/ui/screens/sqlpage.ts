// The SQL console and saved queries (step 6, part 4), laid out as Metabase's: the box, its variables as filter boxes,
// the tables and snippets beside it, the result under it. On a read-only copy of what you can see, made when the page
// opens and let go when you leave or lock (8a); the last query stays while the app is open (8a). Laptop only; a phone
// shows saved queries' results (6b). Someone without the console sees a saved query's result and its SQL (11a).
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, error, type Json, sentence} from '../util.ts';
import {since, wsName} from '../words.ts';
import {localDay} from '../../months.ts';
import {SQL_MAX, VAR_TYPES} from '../../content.ts';
import {csv, fileName} from '../../exports.ts';
import {
  prepare,
  SqlProblem,
  varsIn,
  withSnippets,
  type SqlVar,
} from '../../sql.ts';
import {saveFile, saveSheet, savedViews} from '../views.ts';
import {may} from './entries.ts';
import type {Editor} from './console.ts';
import {EXAMPLES, type ConsoleTable} from '../../sqldocs.ts';
import * as readers from '../../check.ts';

const SHOWN = 2000; // rows on the page, as Metabase (10a); Export CSV has them all

// The console's own worker, holding the copy; Stop ends it and a fresh one loads the same bytes (10a).
class Runner {
  private w!: Worker;
  private waiting = new Map<
    string,
    {resolve: (v: any) => void; reject: (e: Error) => void}
  >();
  private bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.start();
  }
  private start(): void {
    this.w = new Worker('/assets/sqlrun.js', {type: 'module'});
    this.w.onmessage = ({data}) => {
      const p = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if (data.error) p?.reject(new SqlProblem(data.error.message));
      else p?.resolve(data.result);
    };
    void this.ask({op: 'load', bytes: this.bytes});
  }
  ask(msg: Json): Promise<any> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.waiting.set(id, {resolve, reject});
      this.w.postMessage({...msg, id});
    });
  }
  stop(): void {
    this.w.terminate();
    for (const p of this.waiting.values()) p.reject(new SqlProblem('Stopped.'));
    this.waiting.clear();
    this.start();
  }
  close(): void {
    this.w.terminate();
    this.waiting.clear();
  }
}

type Result = {columns: string[]; rows: unknown[][]; count: number; ms: number};
type State = {
  hex: string;
  key: string;
  made: number;
  tables: ConsoleTable[];
  snippets: Json[];
  console: boolean;
  runner: Runner;
  result?: Result;
  error?: string;
  running?: boolean;
  editor?: Editor;
  loading?: Promise<void>;
};
let S: State | null = null;
let kept = {
  text: '',
  values: {} as Record<string, string>,
  types: {} as Record<string, SqlVar['type']>,
}; // 8a: while the app is open

const wide = () => matchMedia('(min-width: 900px)').matches;
const viewId = () => new URLSearchParams(location.search).get('view');

// The copy: made once per visit (and on "Make a fresh copy"), let go on leaving or locking.
function copy(app: App): State | null {
  const key = `${app.current}:${viewId() ?? ''}`;
  if (S && S.key === key) return S;
  if (app.view.copying === key) return null;
  app.view.copying = key;
  void call('consoleCopy', app.current, localDay()).then(
    (c: Json) => {
      S?.runner.close();
      S = {
        hex: app.current,
        key,
        made: c.made,
        tables: c.tables,
        snippets: c.snippets,
        console: c.console,
        runner: new Runner(c.bytes),
      };
      app.held = lock => {
        S?.editor?.destroy();
        S?.runner.close();
        S = null;
        if (lock) kept = {text: '', values: {}, types: {}};
      };
      app.requestUpdate();
    },
    (e: unknown) => {
      app.error = sentence(e);
      app.requestUpdate();
    }
  );
  return null;
}

function fresh(app: App): void {
  S?.editor?.destroy();
  S?.runner.close();
  S = null;
  app.view.copying = '';
  app.requestUpdate();
}

// The variables a query names, its snippets' included.
const varsOf = (text: string, snippets: Json[]): SqlVar[] =>
  varsIn(withSnippetsOr(text, snippets))
    .filter(n => /^[a-z_][a-z0-9_]{0,39}$/.test(n))
    .map(name => ({name, type: kept.types[name] ?? 'text'}));

function withSnippetsOr(text: string, snippets: Json[]): string {
  try {
    return withSnippets(
      text,
      new Map(snippets.map(x => [readers.str(x.name), readers.str(x.sql)]))
    );
  } catch {
    return text;
  }
}

async function run(
  app: App,
  sql: string,
  vars: SqlVar[],
  values: Record<string, string>
): Promise<void> {
  const s = S!;
  s.error = undefined;
  let q: {sql: string; params: (string | number)[]};
  try {
    q = prepare(
      sql,
      new Map(s.snippets.map(x => [readers.str(x.name), readers.str(x.sql)])),
      vars,
      values
    );
  } catch (e) {
    s.error = sentence(e);
    s.result = undefined;
    app.requestUpdate();
    return;
  }
  s.running = true;
  app.requestUpdate();
  try {
    s.result = await s.runner.ask({
      op: 'run',
      sql: q.sql,
      params: q.params,
      limit: SHOWN,
    });
  } catch (e) {
    s.error = sentence(e);
    s.result = undefined;
  }
  s.running = false;
  app.requestUpdate();
}

async function exportAll(
  app: App,
  name: string,
  sql: string,
  vars: SqlVar[],
  values: Record<string, string>
): Promise<void> {
  const q = prepare(
    sql,
    new Map(S!.snippets.map(x => [readers.str(x.name), readers.str(x.sql)])),
    vars,
    values
  );
  const all: Result = await S!.runner.ask({
    op: 'run',
    sql: q.sql,
    params: q.params,
  });
  saveFile({
    name: fileName(name, localDay(), 'csv'),
    type: 'text/csv',
    bytes: new TextEncoder().encode(
      csv({columns: all.columns, rows: all.rows as never})
    ),
  });
}

// --- pieces ---------------------------------------------------------------------------------------------------------

const back = html`<a class="back" href="/analytics"><ib-icon name="back"></ib-icon>Analytics</a>`;
const cellText = (v: unknown) =>
  v === null || v === undefined ? '' : String(v);

function resultTable(s: State): TemplateResult | typeof nothing {
  if (s.running) return html`<p class="help" role="status">Running…</p>`;
  if (s.error)
    return html`<div class="notice over" role="alert"><i></i><p>${s.error}</p></div>`;
  const r = s.result;
  if (!r) return nothing;
  const num = r.rows.length
    ? r.columns.map((_c, i) =>
        r.rows.every(row => row[i] === null || typeof row[i] === 'number')
      )
    : [];
  return html`<p class="meta sql-count">${r.count > r.rows.length ? `${r.rows.length.toLocaleString('en-IN')} of ${r.count.toLocaleString('en-IN')} rows` : `${r.count.toLocaleString('en-IN')} ${r.count === 1 ? 'row' : 'rows'}`}, in ${r.ms} ms</p>
    ${
      r.columns.length
        ? html`<div class="numbers wide sql-result" tabindex="0" role="region" aria-label="The result"><table>
      <thead><tr>${r.columns.map((c, i) => html`<th scope="col" class=${num[i] ? '' : 'text'}>${c}</th>`)}</tr></thead>
      <tbody>${r.rows.map(row => html`<tr>${row.map((v, i) => html`<td class=${num[i] ? '' : 'text'}>${cellText(v)}</td>`)}</tr>`)}</tbody></table></div>`
        : nothing
    }`;
}

// Each {{variable}} as a box above the result, as Metabase's filter widgets; its type picked beside it in the console.
function varBoxes(
  app: App,
  vars: SqlVar[],
  editable: boolean
): TemplateResult | typeof nothing {
  if (!vars.length) return nothing;
  return html`<div class="group sql-vars">${vars.map(
    v => html`<label class="field"><span>${v.name}</span>
    <input aria-label=${v.name} type=${v.type === 'date' ? 'date' : v.type === 'number' ? 'number' : 'text'} .value=${kept.values[v.name] ?? v.default ?? ''}
      @input=${(e: Event) => {
        kept.values[v.name] = readers.elementOf(
          e.target,
          HTMLInputElement
        ).value;
      }} @keydown=${(e: KeyboardEvent) => {
        if (e.key === 'Enter')
          readers
            .elementOf(e.target, HTMLElement)
            .dispatchEvent(new CustomEvent('ib-run', {bubbles: true}));
      }}>
    ${
      editable
        ? html`<select aria-label="${v.name}'s type" @change=${(e: Event) => {
            kept.types[v.name] = readers.elementOf(e.target, HTMLSelectElement)
              .value as SqlVar['type'];
            app.requestUpdate();
          }}>
      ${VAR_TYPES.map(t => html`<option value=${t} ?selected=${t === v.type}>${t === 'text' ? 'Text' : t === 'number' ? 'Number' : 'Date'}</option>`)}</select>`
        : nothing
    }</label>`
  )}</div>`;
}

// The tables and snippets beside the box (12a's tables panel; Metabase's data reference and snippets).
function sidebar(app: App, s: State): TemplateResult {
  const put = (t: string) => s.editor?.insert(t);
  const snippet = (x?: Json) => snippetSheet(app, s, x);
  return html`<aside class="sql-side">
    <p class="day">Examples</p>
    <ul class="sql-snips">${EXAMPLES.map(
      x =>
        html`<li><button class="link" @click=${() => {
          kept.text = x.sql;
          s.editor?.set(x.sql);
          app.requestUpdate();
        }}>${x.name}</button></li>`
    )}</ul>
    <p class="day">Tables</p>
    ${s.tables.map(
      t => html`<details><summary><button class="link" @click=${(e: Event) => {
        e.preventDefault();
        put(t.name);
      }}>${t.name}</button></summary>
      <p class="help sql-about">${t.about}</p>
      <ul class="sql-cols">${t.columns.map(
        c => html`<li><button class="link" @click=${() => put(c.name)}>${c.name}</button> <span class="meta">${c.type}</span>
        ${c.about ? html`<span class="sql-about">${c.about}</span>` : nothing}
        ${c.samples.length ? html`<span class="sql-eg">e.g. ${c.samples.join(', ')}</span>` : nothing}</li>`
      )}</ul></details>`
    )}
    <p class="help">Amounts are whole minor units (paise, cents): divide by 10 to the power of minor for the amount. <code>currencies</code> has each one's minor.</p>
    <p class="day">Snippets</p>
    ${
      s.snippets.length
        ? html`<ul class="sql-snips">${s.snippets.map(
            x => html`<li><button class="link" @click=${() => put(`{{snippet: ${x.name}}}`)}>${x.name}</button>
      <button class="link quiet" @click=${() => snippet(x)}>Edit</button></li>`
          )}</ul>`
        : html`<p class="help">Bits of SQL you use often, put in as {{snippet: name}}.</p>`
    }
    <button class="pill quiet" @click=${() => snippet()}>New snippet</button>
  </aside>`;
}

function snippetSheet(app: App, s: State, x?: Json): void {
  const v = {
    name: readers.opt(readers.str)(x?.name) ?? '',
    sql: readers.opt(readers.str)(x?.sql) ?? s.editor?.selected() ?? '',
  };
  const save = () =>
    app.run(async () => {
      if (!v.name.trim() || !v.sql.trim())
        throw new Error('Give it a name and its SQL');
      if (v.sql.length > SQL_MAX)
        throw new Error(`Up to ${SQL_MAX.toLocaleString('en-IN')} characters`);
      await call('saveSnippet', s.hex, x?.id ?? null, v.name, v.sql);
      s.snippets = await call('snippets', s.hex); // the list only: the copy stays as it was (review C.4.9)
      app.closeSheet();
    });
  const remove = () =>
    app.run(async () => {
      await call('deleteSnippet', s.hex, x!.id);
      s.snippets = s.snippets.filter(y => y.id !== x!.id);
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">${x ? 'Snippet' : 'New snippet'}</h2>
    <div class="group"><label class="field"><span>Name</span><input .value=${v.name} @input=${(
      e: Event
    ) => {
      v.name = readers.elementOf(e.target, HTMLInputElement).value;
    }} autofocus></label>
      <label class="field"><span>SQL</span><textarea class="sql-text" rows="5" .value=${v.sql} @input=${(
        e: Event
      ) => {
        v.sql = readers.elementOf(e.target, HTMLTextAreaElement).value;
      }}></textarea></label></div>
    <p class="help">Everyone here with the console sees and can change it.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy} @click=${save}>Save</button></div>
    ${x ? html`<p class="foot-links"><button class="link danger" @click=${remove}>Delete snippet</button></p>` : nothing}`
  );
}

// --- the page -------------------------------------------------------------------------------------------------------

export function sqlConsole(app: App): TemplateResult {
  if (!app.hasConsole)
    return html`${back}<h1 class="title">SQL console</h1><p class="help">This install of ironbank has no SQL console.</p>`;
  const s = copy(app);
  const id = viewId();
  const list = savedViews(app);
  const x = id ? list?.find(y => y.id === id) : undefined;
  if (!s || (id && !list))
    return html`${back}<h1 class="title">${x?.name ?? 'SQL console'}</h1><p class="help" role="status">Making a read-only copy…</p>${error(app.error)}`;
  if (id && !x)
    return html`${back}<h1 class="title">SQL console</h1><p class="help">That saved query isn't there any more.</p>`;
  return s.console && wide() ? consolePage(app, s, x) : savedQuery(app, s, x);
}

function made(app: App, s: State): TemplateResult {
  return html`<p class="lede">A read-only copy of ${wsName(app.workspace)}, made ${since(new Date(s.made).toISOString())}. It's gone when you leave the console.
    <button class="link" @click=${() => fresh(app)}>Make a fresh copy</button></p>`;
}

function consolePage(app: App, s: State, x?: Json): TemplateResult {
  if (x && app.view.loaded !== x.id) {
    app.view.loaded = x.id;
    kept.text = x.query;
    for (const v of (x.vars ?? []) as SqlVar[]) {
      kept.types[v.name] = v.type;
      if (v.default !== undefined && kept.values[v.name] === undefined)
        kept.values[v.name] = v.default;
    }
    s.editor?.set(x.query);
  }
  const vars = varsOf(kept.text, s.snippets);
  const go = () =>
    void run(app, s.editor?.selected() || kept.text, vars, kept.values);
  if (!s.editor && !s.loading) {
    s.loading = import('./console.ts').then(
      ({mountEditor}) => {
        const el = document.querySelector<HTMLElement>('.sql-editor');
        if (!el || S !== s) return;
        s.editor = mountEditor(el, {
          doc: kept.text,
          tables: s.tables,
          onRun: () => go(),
          onChange: t => {
            kept.text = t;
            app.requestUpdate();
          },
        });
        app.requestUpdate();
      },
      (e: unknown) => {
        app.error = `The console didn't load: ${sentence(e)}`;
        app.requestUpdate();
      }
    );
  }
  const savedVars = vars.map(v => ({
    ...v,
    ...(kept.values[v.name] ? {default: kept.values[v.name]} : {}),
  }));
  const changed =
    x &&
    (x.query !== kept.text ||
      JSON.stringify(x.vars ?? []) !== JSON.stringify(savedVars));
  const content = {path: '/analytics/sql', query: kept.text, vars: savedVars};
  return html`${back}<h1 class="title">${x?.name ?? 'SQL console'}</h1>${made(app, s)}
    <div class="sql-grid" @ib-run=${go}>
      <div class="sql-main">
        <div class="sql-editor"></div>
        ${kept.text.length > SQL_MAX ? html`<p class="error">Up to ${SQL_MAX.toLocaleString('en-IN')} characters to save it.</p>` : nothing}
        ${varBoxes(app, vars, true)}
        <div class="actions sql-acts">
          ${s.running ? html`<button class="pill" @click=${() => s.runner.stop()}>Stop</button>` : html`<button class="pill" @click=${go} title="⌘ Enter">Run</button>`}
          <button class="pill quiet" @click=${() => {
            try {
              s.editor?.format();
            } catch (e) {
              s.error = `It couldn't be formatted: ${sentence(e)}`;
              app.requestUpdate();
            }
          }}>Format</button>
          <span class="meta">⌘ Enter runs it; highlight a part to run only that.</span>
        </div>
        ${resultTable(s)}
        ${error(app.error)}
        <div class="actions">
          ${s.result ? html`<button class="pill quiet" @click=${() => app.run(() => exportAll(app, x?.name ?? 'query', kept.text, vars, kept.values))}>Export CSV</button>` : nothing}
          ${
            x?.may && changed
              ? html`<button class="pill" @click=${() =>
                  app.run(async () => {
                    await call('saveView', app.current, x.id, {
                      ...x,
                      ...content,
                    });
                    app.generation++;
                  })}>Save changes</button>`
              : nothing
          }
          ${x?.may ? html`<button class="pill quiet" @click=${() => void saveSheet(app, x)}>Name and who sees it</button>` : nothing}
          ${may(app, 'view') && kept.text.trim() ? html`<button class="pill quiet" @click=${() => void saveSheet(app, x?.copy ? x : undefined, content)}>${x ? 'Save as new' : 'Save as a view'}</button>` : nothing}
        </div>
      </div>
      ${sidebar(app, s)}
    </div>`;
}

// A saved query's result, run when it opens; its SQL shown, not changed (11a). A phone's way into one too (6b).
function savedQuery(app: App, s: State, x?: Json): TemplateResult {
  if (!x)
    return html`${back}<h1 class="title">SQL console</h1><p class="help">${s.console ? 'The console is on a laptop: a wider screen. Saved queries open here too.' : "Your role doesn't include the SQL console."}</p>`;
  const vars = (x.vars ?? []) as SqlVar[];
  const values = Object.fromEntries(
    vars.map(v => [v.name, kept.values[`${x.id}:${v.name}`] ?? v.default ?? ''])
  );
  const go = () => void run(app, x.query, vars, values);
  if (app.view.ran !== x.id) {
    app.view.ran = x.id;
    queueMicrotask(go);
  }
  const boxes = vars.length
    ? html`<div class="group sql-vars" @ib-run=${go}>${vars.map(
        v => html`<label class="field"><span>${v.name}</span>
    <input type=${v.type === 'date' ? 'date' : v.type === 'number' ? 'number' : 'text'} .value=${values[v.name]}
      @input=${(e: Event) => {
        kept.values[`${x.id}:${v.name}`] = values[v.name] = readers.elementOf(
          e.target,
          HTMLInputElement
        ).value;
      }}
      @keydown=${(e: KeyboardEvent) => {
        if (e.key === 'Enter') go();
      }}></label>`
      )}</div>
    <div class="actions"><button class="pill quiet" @click=${go}>Run again</button></div>`
    : nothing;
  return html`${back}<h1 class="title">${x.name}</h1><p class="lede">Made with SQL by ${x.mine ? 'you' : x.byName}. Worked out on what you can see</p>
    ${boxes}${resultTable(s)}${error(app.error)}
    <div class="actions">${s.result ? html`<button class="pill" @click=${() => app.run(() => exportAll(app, x.name, x.query, vars, values))}>Export CSV</button>` : nothing}</div>
    <details class="sql-shown"><summary>Show the SQL</summary><pre class="sql">${x.query}</pre></details>`;
}
