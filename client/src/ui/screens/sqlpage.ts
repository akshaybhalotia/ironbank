// The SQL console and the saved queries (step 6, part 4).
// The layout is the same as the layout of Metabase.
// The query box is at the top, and its variables show as filter boxes.
// The tables and the snippets are next to the box. The result is under it.
// A query runs on a read-only copy of the data that the user can see (8a).
// The app makes the copy when the page opens. It removes the copy when the
// user goes away or locks the app (8a).
// The last query stays while the app is open (8a).
// The console is only for a laptop. A phone shows the results of saved
// queries (6b).
// A user who does not have the console sees the result of a saved query and
// its SQL (11a).
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, error, screenState, sentence} from '../util.ts';
import type {Result} from '../../tallybound.ts';
import {since, wsName} from '../words.ts';
import {localDay} from '../../months.ts';
import {SQL_MAX, VAR_TYPES} from '../../content.ts';
import {type Cell, csv, fileName} from '../../exports.ts';
import {
  prepare,
  SqlProblem,
  varsIn,
  withSnippets,
  type SqlVar,
} from '../../sql.ts';
import {saveFile, saveSheet, savedViews, type SavedView} from '../views.ts';
import {may} from './entries.ts';
import type {Editor} from './console.ts';
import {EXAMPLES, type ConsoleTable} from '../../sqldocs.ts';
import * as readers from '../../check.ts';

// The number of rows on the page, as in Metabase (10a).
// "Export CSV" gives all the rows.
const SHOWN = 2000;

/**
 * A message from the web worker of the console: the answer to a call, or the
 * error.
 */
type RunnerReply = {id: string; result?: unknown; error?: {message: string}};

/**
 * The state of the console page.
 *
 * It holds the copy that the app makes now, and the saved query that the page
 * loaded or ran.
 */
type SqlPageState = {copying?: string; loaded?: string; ran?: string};
const pageState = screenState<SqlPageState>(() => ({}));

/**
 * The web worker of the console, which holds the copy.
 *
 * "Stop" ends the worker. Then a new worker loads the same bytes (10a).
 */
class Runner {
  private w!: Worker;
  private waiting = new Map<
    string,
    {resolve: (v: unknown) => void; reject: (e: Error) => void}
  >();
  private bytes: Uint8Array;
  /**
   * Start a web worker that loads the copy.
   *
   * @param bytes - The copy of the database, as bytes.
   */
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.start();
  }
  /** Start a web worker, and load the copy into it. */
  private start(): void {
    this.w = new Worker('/assets/sqlrun.js', {type: 'module'});
    this.w.addEventListener('message', ({data}: MessageEvent<RunnerReply>) => {
      const p = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if (data.error) p?.reject(new SqlProblem(data.error.message));
      else p?.resolve(data.result);
    });
    void this.ask({op: 'load', bytes: this.bytes});
  }
  /**
   * Send a message to the web worker, and wait for its answer.
   *
   * @param msg - The message.
   * @returns The result. The promise rejects with `SqlProblem` if the worker
   *   gives an error or if the worker stops.
   */
  ask(msg: Record<string, unknown>): Promise<unknown> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.waiting.set(id, {resolve, reject});
      this.w.postMessage({...msg, id}, []);
    });
  }
  /**
   * Stop the web worker, then start a new worker with the same copy.
   *
   * Each message that waits for an answer gets the error "Stopped.".
   */
  stop(): void {
    this.w.terminate();
    for (const p of this.waiting.values()) p.reject(new SqlProblem('Stopped.'));
    this.waiting.clear();
    this.start();
  }
  /**
   * End the web worker.
   *
   * The messages that wait for an answer do not get an answer.
   */
  close(): void {
    this.w.terminate();
    this.waiting.clear();
  }
}

/**
 * The result of a query.
 *
 * It holds the columns, the rows that the page shows, the number of all the
 * rows, and the time for the query.
 */
type Ran = {columns: string[]; rows: Cell[][]; count: number; ms: number};

/**
 * Read a cell of the result of a query.
 *
 * @param v - The value.
 * @param what - The name of the value, for the error.
 * @returns The cell: text, a number or `null`.
 * @throws Malformed if the value is a different type.
 */
function readCell(v: unknown, what?: string): Cell {
  if (v === null || typeof v === 'number') return v;
  return readers.str(v, what);
}

/**
 * Read the result of a query, as the web worker of the console sends it.
 *
 * @param v - The value.
 * @returns The result.
 * @throws Malformed if the value is not a result.
 */
function readRan(v: unknown): Ran {
  const r = readers.rec(v, 'result');
  return {
    columns: readers.listOf(r.columns, readers.str, 'columns'),
    rows: readers.listOf(
      r.rows,
      (row, what) => readers.listOf(row, readCell, what),
      'rows'
    ),
    count: readers.num(r.count, 'count'),
    ms: readers.num(r.ms, 'ms'),
  };
}

/**
 * Get the type of a variable, as `SqlVar` has it.
 *
 * @param t - The type, from a saved view or from the selection of the user.
 * @returns The type, if it is text, number or date.
 * @throws Malformed if it is a different type.
 */
function varType(t: string): SqlVar['type'] {
  if (t === 'text' || t === 'number' || t === 'date') return t;
  throw new readers.Malformed(`type: expected text, number or date, got ${t}`);
}

/**
 * Get the variables of a saved view, as the console uses them.
 *
 * @param x - The saved view.
 * @returns The variables.
 * @throws Malformed if a variable has a type that is not text, number or date.
 */
const varsOfView = (x: SavedView): SqlVar[] =>
  (x.vars ?? []).map(v => ({...v, type: varType(v.type)}));

/** A snippet of SQL, as the engine gives it in its list. */
type Snippet = Result<'snippets'>[number];
/** The data of the console: the copy, its web worker and the last result. */
type State = {
  hex: string;
  key: string;
  made: number;
  tables: ConsoleTable[];
  snippets: Snippet[];
  console: boolean;
  runner: Runner;
  result?: Ran;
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
}; // 8a: this stays while the app is open

/**
 * Tell if the screen is wide, as on a laptop.
 *
 * @returns `true` if the screen is 900 pixels wide or more.
 */
const wide = () => matchMedia('(min-width: 900px)').matches;
/**
 * Get the identifier of the saved view in the address.
 *
 * @returns The identifier, or `null` if the address does not have one.
 */
const viewId = () => new URLSearchParams(location.search).get('view');

/**
 * Get the copy, or start to make it.
 *
 * The app makes the copy one time for each visit, and again on "Make a fresh
 * copy". It removes the copy when the user goes away or locks the app.
 *
 * @param app - The app.
 * @returns The data of the console, or `null` until the copy is ready.
 */
function copy(app: App): State | null {
  const key = `${app.current}:${viewId() ?? ''}`;
  if (S && S.key === key) return S;
  const v = pageState(app);
  if (v.copying === key) return null;
  v.copying = key;
  void call('consoleCopy', app.current, localDay()).then(
    c => {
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

/**
 * Remove the copy. Then the page makes a new copy.
 *
 * @param app - The app.
 */
function fresh(app: App): void {
  S?.editor?.destroy();
  S?.runner.close();
  S = null;
  pageState(app).copying = '';
  app.requestUpdate();
}

/**
 * Get the variables that a query names, with the variables in its snippets.
 *
 * @param text - The query.
 * @param snippets - The snippets.
 * @returns The variables that have a correct name. Each variable has its type
 *   from `kept`, or the type text.
 */
const varsOf = (text: string, snippets: Snippet[]): SqlVar[] =>
  varsIn(withSnippetsOr(text, snippets))
    .filter(n => /^[a-z_][a-z0-9_]{0,39}$/.test(n))
    .map(name => ({name, type: kept.types[name] ?? 'text'}));

/**
 * Put the snippets into a query, if possible.
 *
 * @param text - The query.
 * @param snippets - The snippets.
 * @returns The query with its snippets, or the query as it is if the snippets
 *   cause an error.
 */
function withSnippetsOr(text: string, snippets: Snippet[]): string {
  try {
    return withSnippets(text, new Map(snippets.map(x => [x.name, x.sql])));
  } catch {
    return text;
  }
}

/**
 * Run a query on the copy, and show the result or the error.
 *
 * The page shows a maximum of `SHOWN` rows.
 *
 * @param app - The app.
 * @param sql - The query.
 * @param vars - The variables of the query.
 * @param values - The values that the user typed for the variables.
 */
async function run(
  app: App,
  sql: string,
  vars: SqlVar[],
  values: Record<string, string>
): Promise<void> {
  const s = S!;
  s.error = undefined;
  let q: {sql: string; params: Array<string | number>};
  try {
    q = prepare(
      sql,
      new Map(s.snippets.map(x => [x.name, x.sql])),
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
    s.result = readRan(
      await s.runner.ask({
        op: 'run',
        sql: q.sql,
        params: q.params,
        limit: SHOWN,
      })
    );
  } catch (e) {
    s.error = sentence(e);
    s.result = undefined;
  }
  s.running = false;
  app.requestUpdate();
}

/**
 * Run a query for all its rows, and save the rows as a CSV file.
 *
 * @param app - The app.
 * @param name - The name for the file.
 * @param sql - The query.
 * @param vars - The variables of the query.
 * @param values - The values that the user typed for the variables.
 * @throws SqlProblem if the query is not correct or if the web worker gives an
 *   error.
 * @throws Malformed if the web worker does not send a result.
 */
async function exportAll(
  app: App,
  name: string,
  sql: string,
  vars: SqlVar[],
  values: Record<string, string>
): Promise<void> {
  const q = prepare(
    sql,
    new Map(S!.snippets.map(x => [x.name, x.sql])),
    vars,
    values
  );
  const all = readRan(
    await S!.runner.ask({
      op: 'run',
      sql: q.sql,
      params: q.params,
    })
  );
  saveFile({
    name: fileName(name, localDay(), 'csv'),
    type: 'text/csv',
    bytes: new TextEncoder().encode(
      csv({columns: all.columns, rows: all.rows})
    ),
  });
}

// --- pieces ---------------------------------------------------------------------------------------------------------

const back = html`<a class="back" href="/analytics"><ib-icon name="back"></ib-icon>Analytics</a>`;
/**
 * Write a cell as text.
 *
 * @param v - The cell.
 * @returns The text, or "" for `null`.
 */
const cellText = (v: Cell) => (v === null ? '' : String(v));

/**
 * Show the result of the last query, its error, or that it runs.
 *
 * @param s - The data of the console.
 * @returns The result, or the Lit value `nothing` if there is no result.
 */
function resultTable(s: State): TemplateResult | typeof nothing {
  if (s.running) return html`<p class="help" role="status">Running…</p>`;
  if (s.error)
    return html`<div class="notice over" role="alert"><i></i><p>${s.error}</p></div>`;
  const r = s.result;
  if (!r) return nothing;
  const num = r.rows.length
    ? r.columns.map((column, i) =>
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

/**
 * Show each `{{variable}}` as a box above the result.
 *
 * The boxes are the same as the filter widgets of Metabase. In the console,
 * the user selects the type of each variable next to its box.
 *
 * @param app - The app.
 * @param vars - The variables.
 * @param editable - If `true`, the user can select the type.
 * @returns The boxes, or the Lit value `nothing` if there are no variables.
 */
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
        kept.values[v.name] = readers.fieldValue(e.target);
      }} @keydown=${(e: KeyboardEvent) => {
        if (e.key === 'Enter')
          readers
            .elementOf(e.target, HTMLElement)
            .dispatchEvent(new CustomEvent('ib-run', {bubbles: true}));
      }}>
    ${
      editable
        ? html`<select aria-label="${v.name}'s type" @change=${(e: Event) => {
            kept.types[v.name] = varType(
              readers.elementOf(e.target, HTMLSelectElement).value
            );
            app.requestUpdate();
          }}>
      ${VAR_TYPES.map(t => html`<option value=${t} ?selected=${t === v.type}>${t === 'text' ? 'Text' : t === 'number' ? 'Number' : 'Date'}</option>`)}</select>`
        : nothing
    }</label>`
  )}</div>`;
}

/**
 * Show the tables and the snippets next to the query box.
 *
 * This is the tables panel of 12a. It is also the data reference and the
 * snippets of Metabase.
 *
 * @param app - The app.
 * @param s - The data of the console.
 * @returns The sidebar.
 */
function sidebar(app: App, s: State): TemplateResult {
  /**
   * Put text into the editor, in place of the selected text.
   *
   * @param t - The text.
   * @returns `undefined`.
   */
  const put = (t: string) => s.editor?.insert(t);
  /**
   * Open the sheet for a snippet.
   *
   * @param x - The snippet, or `undefined` for a new snippet.
   * @returns `undefined`.
   */
  const snippet = (x?: Snippet) => snippetSheet(app, s, x);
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
        : html`<p class="help">Parts of SQL that you use frequently. Add one to a query as {{snippet: name}}.</p>`
    }
    <button class="pill quiet" @click=${() => snippet()}>New snippet</button>
  </aside>`;
}

/**
 * Open the sheet that adds or changes a snippet.
 *
 * A new snippet starts with the text that the user selected in the editor.
 *
 * @param app - The app.
 * @param s - The data of the console.
 * @param x - The snippet, or `undefined` for a new snippet.
 */
function snippetSheet(app: App, s: State, x?: Snippet): void {
  const v = {
    name: x?.name ?? '',
    sql: x?.sql ?? s.editor?.selected() ?? '',
  };
  /**
   * Check the snippet and keep it.
   *
   * @returns `true` if the step worked, or `false` if not.
   */
  const save = () =>
    app.run(async () => {
      if (!v.name.trim() || !v.sql.trim())
        throw new Error('Give it a name and its SQL');
      if (v.sql.length > SQL_MAX)
        throw new Error(`Up to ${SQL_MAX.toLocaleString('en-IN')} characters`);
      await call('saveSnippet', s.hex, x?.id ?? null, v.name, v.sql);
      // Get only the list again. The copy stays as it was (review C.4.9).
      s.snippets = await call('snippets', s.hex);
      app.closeSheet();
    });
  /**
   * Remove the snippet.
   *
   * @returns `true` if the step worked, or `false` if not.
   */
  const remove = () =>
    app.run(async () => {
      await call('deleteSnippet', s.hex, x?.id ?? '');
      s.snippets = s.snippets.filter(y => y.id !== x?.id);
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">${x ? 'Snippet' : 'New snippet'}</h2>
    <div class="group"><label class="field"><span>Name</span><input .value=${v.name} @input=${(
      e: Event
    ) => {
      v.name = readers.fieldValue(e.target);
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

/**
 * Show the SQL console, or the saved query in the address.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function sqlConsole(app: App): TemplateResult {
  if (!app.hasConsole)
    return html`${back}<h1 class="title">SQL console</h1><p class="help">This install of Tallybound has no SQL console.</p>`;
  const s = copy(app);
  const id = viewId();
  const list = savedViews(app);
  const x = id ? list?.find(y => y.id === id) : undefined;
  if (!s || (id && !list))
    return html`${back}<h1 class="title">${x?.name ?? 'SQL console'}</h1><p class="help" role="status">Making a read-only copy…</p>${error(app.error)}`;
  if (id && !x)
    return html`${back}<h1 class="title">SQL console</h1><p class="help">That saved query is not there any more.</p>`;
  return s.console && wide() ? consolePage(app, s, x) : savedQuery(app, s, x);
}

/**
 * Tell when the app made the read-only copy, with a button for a new copy.
 *
 * @param app - The app.
 * @param s - The data of the console.
 * @returns The line of text.
 */
function made(app: App, s: State): TemplateResult {
  return html`<p class="lede">A read-only copy of ${wsName(app.workspace)}, made ${since(new Date(s.made).toISOString())}. Tallybound removes it when you leave the console.
    <button class="link" @click=${() => fresh(app)}>Make a fresh copy</button></p>`;
}

/**
 * Show the console on a laptop, with a saved view if there is one.
 *
 * @param app - The app.
 * @param s - The data of the console.
 * @param x - The saved view, or `undefined`.
 * @returns The page.
 */
function consolePage(app: App, s: State, x?: SavedView): TemplateResult {
  const page = pageState(app);
  if (x && page.loaded !== x.id) {
    page.loaded = x.id;
    kept.text = x.query;
    for (const v of varsOfView(x)) {
      kept.types[v.name] = v.type;
      if (v.default !== undefined && kept.values[v.name] === undefined)
        kept.values[v.name] = v.default;
    }
    s.editor?.set(x.query);
  }
  const vars = varsOf(kept.text, s.snippets);
  /** Run the selected text, or all the query if the user selected no text. */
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
        app.error = `The console did not load: ${sentence(e)}`;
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
              s.error = `Tallybound could not format it: ${sentence(e)}`;
              app.requestUpdate();
            }
          }}>Format</button>
          <span class="meta">⌘ Enter runs it. To run only a part, highlight that part.</span>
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

/**
 * Show the result of a saved query.
 *
 * The query runs when the page opens. The page shows its SQL, but the user
 * cannot change it (11a). A phone also uses this page to open a saved query
 * (6b).
 *
 * @param app - The app.
 * @param s - The data of the console.
 * @param x - The saved query, or `undefined`.
 * @returns The page.
 */
function savedQuery(app: App, s: State, x?: SavedView): TemplateResult {
  if (!x)
    return html`${back}<h1 class="title">SQL console</h1><p class="help">${s.console ? 'The console is on a laptop: a wider screen. Saved queries open here too.' : 'Your role does not include the SQL console.'}</p>`;
  const vars = varsOfView(x);
  const values = Object.fromEntries(
    vars.map(v => [v.name, kept.values[`${x.id}:${v.name}`] ?? v.default ?? ''])
  );
  /** Run the saved query with the values in the boxes. */
  const go = () => void run(app, x.query, vars, values);
  const page = pageState(app);
  if (page.ran !== x.id) {
    page.ran = x.id;
    queueMicrotask(go);
  }
  const boxes = vars.length
    ? html`<div class="group sql-vars" @ib-run=${go}>${vars.map(
        v => html`<label class="field"><span>${v.name}</span>
    <input type=${v.type === 'date' ? 'date' : v.type === 'number' ? 'number' : 'text'} .value=${values[v.name]}
      @input=${(e: Event) => {
        kept.values[`${x.id}:${v.name}`] = values[v.name] = readers.fieldValue(
          e.target
        );
      }}
      @keydown=${(e: KeyboardEvent) => {
        if (e.key === 'Enter') go();
      }}></label>`
      )}</div>
    <div class="actions"><button class="pill quiet" @click=${go}>Run again</button></div>`
    : nothing;
  return html`${back}<h1 class="title">${x.name}</h1><p class="lede">Made with SQL by ${x.mine ? 'you' : x.byName}. Calculated from what you can see</p>
    ${boxes}${resultTable(s)}${error(app.error)}
    <div class="actions">${s.result ? html`<button class="pill" @click=${() => app.run(() => exportAll(app, x.name, x.query, vars, values))}>Export CSV</button>` : nothing}</div>
    <details class="sql-shown"><summary>Show the SQL</summary><pre class="sql">${x.query}</pre></details>`;
}
