// Saved views (step 6, part 2): a page with its settings, kept in the workspace with who sees it (8, 18b; 2b, 3b, 4b).
// Its maker picks who sees it; its maker, or any earner if it's shared, changes or deletes it; others copy it as their own.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from './app.ts';
import {call, error} from './util.ts';
import type {Result} from '../ironbank.ts';
import {fileName} from '../exports.ts';
import {localDay} from '../months.ts';
import {roleLabel} from './words.ts';
import {NAME_MAX, SQL_PATH} from '../content.ts';
import {may} from './screens/entries.ts';
import * as readers from '../check.ts';

/** A saved view, as the engine lists it. */
export type SavedView = Result<'views'>[number];
/** A view being saved: a new one or a copy has no id yet. */
export type ViewDraft = Omit<SavedView, 'id'> & {id: string | null};

const cache = new Map<string, SavedView[] | null>(); // workspace and generation -> its views; null while loading

// The views you can see here, loaded once per change to the workspace.
export function savedViews(app: App): SavedView[] | undefined {
  const key = `${app.current}:${app.generation}`;
  if (!cache.has(key)) {
    cache.clear();
    cache.set(key, null);
    void call('views', app.current).then(
      x => {
        cache.set(key, x);
        app.requestUpdate();
      },
      () => {
        cache.set(key, []);
        app.requestUpdate();
      }
    );
  }
  return cache.get(key) ?? undefined;
}

export const viewHref = (x: {
  path: string;
  query: string;
  id: string;
}): string =>
  x.path === SQL_PATH
    ? `${x.path}?view=${x.id}`
    : `${x.path}?${x.query ? `${x.query}&` : ''}view=${x.id}`; // a query's SQL stays out of the address
// The page's settings, as saved: its address's query, without which saved view it came from.
const queryNow = (): string => {
  const p = new URLSearchParams(location.search);
  p.delete('view');
  return p.toString();
};
const whoWords = (x: SavedView): string =>
  x.who === 'me'
    ? 'Only you'
    : x.who === 'all'
      ? 'Everyone here'
      : x.who === 'roles'
        ? readers
            .listOf(x.roles, readers.str)
            .map((r, i) =>
              roleLabel({
                preset: ['earner', 'spender', 'viewer'].includes(r),
                name: x.roleNames?.[i] ?? r,
              })
            )
            .join(', ')
        : `${readers.listOf(x.members, readers.str).length} chosen`;

// Above a view's page: its name and who sees it, with what you may do; or Save view.
// What a view can export (9a): its numbers as CSV, and a chart as an SVG picture.
export type Numbers = {
  columns: string[];
  rows: Array<Array<string | number | null>>;
};
export type ViewExport = {name: string; csv: () => Numbers; svg?: () => string};

// A file made on this device, handed to the browser to save.
export function saveFile(f: {
  name: string;
  type: string;
  bytes: Uint8Array;
}): void {
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([f.bytes.slice()], {type: f.type})),
    download: f.name,
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const exportCsv = (app: App, exp: ViewExport) =>
  app.run(async () => saveFile(await call('viewExport', exp.name, exp.csv())));
const exportSvg = (exp: ViewExport) =>
  saveFile({
    name: fileName(exp.name, localDay(), 'svg'),
    type: 'image/svg+xml',
    bytes: new TextEncoder().encode(exp.svg!()),
  });

// A chart's export (11a), or a phone's "…" (9b): the choices in a sheet.
function exportSheet(app: App, exp: ViewExport, phone: boolean): void {
  const choice = (
    label: string,
    help: string,
    go: () => unknown
  ) => html`<button class="item" @click=${() => {
    app.closeSheet();
    void go();
  }}><span class="ico neutral"><ib-icon name="in"></ib-icon></span>
    <span><span class="what">${label}</span><span class="meta">${help}</span></span><span></span></button>`;
  app.openSheet(
    () => html`<h2 class="title small">${phone ? 'More' : `Export ${exp.name}`}</h2><div class="list kinds">
    ${exp.svg ? choice('Picture (SVG)', 'The chart as you see it', () => exportSvg(exp)) : nothing}
    ${choice(exp.svg ? 'Numbers (CSV)' : 'Export these (CSV)', exp.svg ? 'Month, spent, got' : "What's shown, as a spreadsheet", () => exportCsv(app, exp))}</div>
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button></div>`
  );
}

export function viewBar(
  app: App,
  exp?: ViewExport
): TemplateResult | typeof nothing {
  const list = savedViews(app);
  const id = new URLSearchParams(location.search).get('view');
  const x = id ? list?.find(y => y.id === id) : undefined;
  const out = exp
    ? html`<button class="pill quiet lap-i" @click=${() => (exp.svg ? exportSheet(app, exp, false) : void exportCsv(app, exp))}>Export</button>
    <button class="pill quiet ph-i" aria-label="More" @click=${() => exportSheet(app, exp, true)}>…</button>`
    : nothing;
  if (!x)
    return may(app, 'view') || exp
      ? html`<div class="viewbar">${may(app, 'view') ? html`<button class="pill quiet" @click=${() => void saveSheet(app)}>Save view</button>` : nothing}${out}</div>`
      : nothing;
  const changed = queryNow() !== x.query;
  return html`<div class="viewbar"><p class="meta"><b>${x.name}</b>. ${x.mine ? 'Yours' : `By ${x.byName}`}. Seen by ${x.who === 'me' ? 'only its maker' : x.who === 'all' ? 'everyone' : x.who === 'roles' ? 'some roles' : 'some members'}</p>
    ${
      x.may && changed
        ? html`<button class="pill" @click=${() =>
            app.run(async () => {
              await call('saveView', app.current, x.id, {
                ...x,
                query: queryNow(),
              });
              app.generation++;
            })}>Save changes</button>`
        : nothing
    }
    ${x.may ? html`<button class="pill quiet" @click=${() => void saveSheet(app, x)}>Name and who sees it</button>` : nothing}
    ${x.copy ? html`<button class="pill quiet" @click=${() => void saveSheet(app, {...x, id: null, who: 'me', copy: true})}>Copy as mine</button>` : nothing}${out}</div>`;
}

// Saving a view, new or changed: its name and who sees it (8, 18b). Any earner sees that they may change a shared one.
// `content`: what to keep when it isn't the address's (a saved query's SQL and variables).
export async function saveSheet(
  app: App,
  x?: ViewDraft,
  content?: {path: string; query: string; vars: SavedView['vars']}
): Promise<void> {
  const [members, roles] = await Promise.all([
    call('members', app.current),
    call('roles', app.current),
  ]).catch((): [Result<'members'>, Result<'roles'>] => [[], []]);
  const v = {
    name: x?.name ?? '',
    who: x?.who ?? 'me',
    roles: [...(x?.roles ?? [])],
    members: [...(x?.members ?? [])],
  };
  const others = members.filter(m => !m.me);
  const toggle = (k: 'roles' | 'members', id: string) => {
    v[k] = v[k].includes(id) ? v[k].filter(y => y !== id) : [...v[k], id];
    app.requestUpdate();
  };
  const save = () =>
    app.run(async () => {
      const name = v.name.trim();
      if (!name || Array.from(name).length > NAME_MAX)
        throw new Error(`Give it a name, up to ${NAME_MAX} characters`);
      if (v.who === 'roles' && !v.roles.length)
        throw new Error('Tick a role at least');
      if (v.who === 'members' && !v.members.length)
        throw new Error('Tick a member at least');
      const editing = x?.id && !x.copy;
      const path = content?.path ?? x?.path ?? location.pathname;
      const query = content?.query ?? (x ? x.query : queryNow());
      const id = await call('saveView', app.current, editing ? x.id : null, {
        name,
        path,
        query,
        who: v.who,
        roles: v.roles,
        members: v.members,
        vars: content?.vars ?? x?.vars,
      });
      app.closeSheet();
      app.generation++;
      app.go(viewHref({path, query, id}));
    });
  const remove = () =>
    app.run(async () => {
      await call('deleteView', app.current, x?.id ?? '');
      app.closeSheet();
      app.generation++;
      app.go('/analytics');
    });
  const seg = (k: string, label: string) =>
    html`<label><input type="radio" name="who" .checked=${v.who === k} @change=${() => {
      v.who = k;
      app.requestUpdate();
    }}><span>${label}</span></label>`;
  const editing = x?.id && !x.copy;
  app.openSheet(
    () => html`<h2 class="title small">${x?.copy ? 'Copy as mine' : editing ? 'Name and who sees it' : 'Save view'}</h2>
    <div class="group"><label class="field"><span>Name</span><input .value=${v.name} @input=${(
      e: Event
    ) => {
      v.name = readers.elementOf(e.target, HTMLInputElement).value;
    }} autofocus></label></div>
    <p class="day">Who sees it</p>
    <div class="seg" role="radiogroup" aria-label="Who sees it">${seg('me', 'Me')}${seg('all', 'Everyone')}${seg('roles', 'Roles')}${others.length ? seg('members', 'Members') : nothing}</div>
    ${v.who === 'roles' ? html`<div class="checks">${roles.map(r => html`<label class="check"><input type="checkbox" .checked=${v.roles.includes(r.id)} @change=${() => toggle('roles', r.id)}><i></i><span>${roleLabel(r)}</span></label>`)}</div>` : nothing}
    ${v.who === 'members' ? html`<div class="checks">${others.map(m => html`<label class="check"><input type="checkbox" .checked=${v.members.includes(m.userId)} @change=${() => toggle('members', m.userId)}><i></i><span>${m.name ?? 'A member'}</span></label>`)}</div>` : nothing}
    <p class="help">${v.who === 'me' ? 'Only you see it.' : 'Each person sees only what they could see anyway. Any earner can change or delete a shared view.'}</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy} @click=${save}>Save</button></div>
    ${editing ? html`<p class="foot-links"><button class="link danger" @click=${remove}>Delete view</button></p>` : nothing}`
  );
}

/**
 * What kind of page a saved view keeps, in words.
 *
 * @param x - The view.
 * @returns Its kind: "A pivot", "Trends" and so on.
 */
const kind = (x: SavedView): string =>
  x.path === '/'
    ? 'The Log, filtered'
    : x.path.startsWith('/analytics/pivot')
      ? 'A pivot'
      : x.path.startsWith('/analytics/wide')
        ? 'The wide view'
        : x.path.startsWith('/analytics/over')
          ? 'Over and under'
          : x.path === SQL_PATH
            ? 'A query'
            : 'Trends';

// Analytics' list: your views, then those shared with you (5b).
export function viewList(
  app: App,
  item: (href: string, what: string, meta: string) => TemplateResult
): TemplateResult | typeof nothing {
  const list = savedViews(app)?.filter(
    x => x.path !== SQL_PATH || app.hasConsole
  );
  if (!list?.length) return nothing;
  const mine = list.filter(x => x.mine);
  const shared = list.filter(x => !x.mine);
  return html`${mine.length ? html`<p class="sub-h">Your views</p><div class="group">${mine.map(x => item(viewHref(x), x.name, `${kind(x)}. ${whoWords(x)}`))}</div>` : nothing}
    ${shared.length ? html`<p class="sub-h">Shared with you</p><div class="group">${shared.map(x => item(viewHref(x), x.name, `${kind(x)} by ${x.byName}`))}</div>` : nothing}`;
}
