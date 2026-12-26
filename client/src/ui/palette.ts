// The command palette (step 6, part 5). The user opens it with ⌘K, the Search
// row of the sidebar, or the search button on a phone.
// It shows the actions, places and views that the role can use (1a, 2a).
// It finds entries through "Search the Log for" (3a).
// It keeps the recent choices by their ID only (4a).

import {html, nothing, type TemplateResult} from 'lit';
import type {App} from './app.ts';
import {call} from './util.ts';
import {wsName} from './words.ts';
import {
  before,
  find,
  remember,
  type Item,
  type Part,
  type Section,
} from '../palette.ts';
import {LOAN_TYPES, SQL_PATH} from '../content.ts';
import {addList, entrySheet, isEarner, may} from './screens/entries.ts';
import {headSheet, moveSheet, spendSheet} from './screens/budget.ts';
import {debtSheet} from './screens/debts.ts';
import {startAdding} from './screens/books.ts';
import {inviteSheet} from './screens/members.ts';
import {planNext} from './screens/drafts.ts';
import {lockSetting} from './screens/lock.ts';
import {savedViews, viewHref} from './views.ts';
import * as readers from '../check.ts';

type Choice = Item & {run: () => void; recent?: boolean};
const HEADING: Record<Section, string> = {
  action: 'Actions',
  place: 'Places',
  view: 'Views',
};
const COMMON = ['add:spend', 'add'];
/**
 * Give the storage key for the recent choices of the workspace.
 *
 * @param app - The app.
 * @returns The key.
 */
const recentKey = (app: App) => `palette:${app.current}`;
/**
 * Read the recent choices of the workspace from this device.
 *
 * @param app - The app.
 * @returns The IDs of the recent choices. The list is empty if there are no
 *   choices, or if the value is not a list of IDs.
 */
const recentOf = (app: App): string[] => {
  try {
    return readers.listOf(
      JSON.parse(localStorage.getItem(recentKey(app)) ?? '[]'),
      readers.str,
      'recent'
    );
  } catch {
    return [];
  }
};

/**
 * Tell if this device is a Mac, an iPhone or an iPad.
 *
 * @returns True if it is one of them.
 */
export const isMac = (): boolean => /Mac|iPhone|iPad/.test(navigator.platform);
/**
 * Give the keys that open the command palette on this device.
 *
 * @returns "⌘K" or "Ctrl K".
 */
export const paletteKey = (): string => (isMac() ? '⌘K' : 'Ctrl K');

/**
 * Wait for a call, and give `null` if it fails.
 *
 * @param p - The call.
 * @returns The answer, or `null`.
 */
const orNull = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

/**
 * Make all the choices that the palette can find, with the action of each.
 *
 * The palette reads them when it opens.
 *
 * @param app - The app.
 * @returns The choices.
 */
async function choices(app: App): Promise<Choice[]> {
  const hex = app.current;
  const [b, accounts, members, tags] = await Promise.all([
    orNull(call('budget', hex)),
    orNull(call('accounts', hex)),
    app.workspace?.kind === 'household'
      ? orNull(call('members', hex))
      : Promise.resolve([]),
    orNull(call('tags', hex)),
  ]);
  /**
   * Make a function that goes to a path.
   *
   * @param path - The path.
   * @returns The function.
   */
  const go = (path: string) => () => app.go(path);
  const out: Choice[] = [];
  /**
   * Add an action to the choices.
   *
   * @param id - The ID of the action.
   * @param label - The text of the action.
   * @param run - The function that does the action.
   * @param meta - The text after the label, if there is one.
   * @param key - The key for the action on a keyboard, if there is one.
   * @returns The new number of choices.
   */
  const act = (
    id: string,
    label: string,
    run: () => void,
    meta?: string,
    key?: string
  ) => out.push({id, section: 'action', label, run, meta, key, recent: true});
  const heads = b?.heads ?? [];
  const groupName = new Map((b?.groups ?? []).map(g => [g.id, g.name]));
  const live = heads.filter(h => !h.stopped);
  const anyAccount = (accounts ?? []).some(
    a => !a.closed && !LOAN_TYPES.includes(a.type)
  );

  if (may(app, 'spend') && anyAccount)
    act(
      'add:spend',
      'Add spend',
      () => void spendSheet(app, 'spend'),
      undefined,
      'N'
    );
  if (may(app, 'spend') && anyAccount)
    for (const h of live)
      act(
        `add-to:${h.id}`,
        `Add spend to ${h.name}`,
        () => void spendSheet(app, 'spend', undefined, {head: h.id})
      );
  if (may(app, 'refund') && anyAccount)
    act('add:refund', 'Add refund', () => void spendSheet(app, 'refund'));
  if (may(app, 'move') && live.length > 1)
    act('add:move', 'Move between budget heads', () => void moveSheet(app));
  if (may(app, 'transfer'))
    act('add:transfer', 'Add transfer', () => void entrySheet(app, 'transfer'));
  if (may(app, 'debt') && app.workspace?.kind === 'household')
    act('add:debt', 'Paid for someone', () => void debtSheet(app));
  if (may(app, 'income'))
    act('add:income', 'Add income', () => void entrySheet(app, 'income'));
  if (may(app, 'account'))
    act('add:account', 'Add account', () => startAdding(app));
  if (may(app, 'head'))
    act('add:head', 'Add budget head', () => void headSheet(app));
  if (may(app, 'draft') && b)
    act('plan', 'Plan next month', () => planNext(app, b), undefined, 'P');
  if (app.workspace?.kind === 'household' && isEarner(app))
    act('invite', 'Invite someone', () => inviteSheet(app), undefined, 'I');
  act('export', 'Export this workspace', go('/settings/export'));
  if (may(app, 'view'))
    act(
      'new-view',
      'Make a new view',
      go('/analytics/pivot'),
      'Start from a pivot'
    );
  if (lockSetting())
    act('lock', 'Lock tallybound', () => {
      app.locked = true;
      app.letGo(true);
      app.requestUpdate();
    });
  for (const w of app.workspaces)
    if (w.id !== app.current && w.status !== 'gone')
      act(`switch:${w.id}`, `Switch to ${wsName(w)}`, () => {
        app.choose(w.id);
        app.go(w.status === 'ok' ? '/' : '/workspace');
      });
  if (
    !out.some(x => x.id === 'add:spend') &&
    [...out].some(x => x.id.startsWith('add:'))
  )
    act(
      'add',
      'Add',
      () => addList(app, () => startAdding(app)),
      undefined,
      'N'
    );

  /**
   * Add a place to the choices.
   *
   * @param id - The ID of the place.
   * @param label - The text of the place.
   * @param words - The words that the search also finds.
   * @param path - The path of the place.
   * @param meta - The text after the label. If there is no value, it is
   *   `words`.
   * @param recent - True if the palette can keep the choice as recent.
   * @returns The new number of choices.
   */
  const place = (
    id: string,
    label: string,
    words: string,
    path: string,
    meta = words,
    recent = true
  ) =>
    out.push({id, section: 'place', label, words, meta, run: go(path), recent});
  const membersScreen: Array<[string, string, string?]> =
    app.workspace?.kind === 'household' ? [['/members', 'Members', '5']] : [];
  const screens: Array<[string, string, string?]> = [
    ['/', 'Log', '1'],
    ['/budget', 'Budget', '2'],
    ['/analytics', 'Analytics', '3'],
    ['/books', 'Books', '4'],
    ...membersScreen,
    ['/notifications', 'Notifications'],
    ['/settings', 'Settings'],
    ['/settings/devices', 'Signed-in devices'],
    ['/settings/lock', 'App lock'],
    ['/settings/export', 'Export'],
    ['/settings/backups', 'Backups'],
    ['/repeating', 'Repeating'],
    ['/budget/drafts', 'Drafts'],
    ['/budget/projection', 'Projection'],
    ['/budget/whatif', 'What-if'],
  ];
  for (const [path, label, key] of screens)
    out.push({
      id: `screen:${path}`,
      section: 'place',
      label,
      words: 'screen',
      meta: 'Screen',
      key,
      run: go(path),
      recent: true,
    });
  for (const h of heads)
    place(
      `head:${h.id}`,
      h.name,
      'budget head',
      `/budget/${h.id}`,
      [`Budget head${h.stopped ? ', stopped' : ''}`, groupName.get(h.group)]
        .filter(Boolean)
        .join(', ')
    );
  for (const [id, name] of groupName)
    place(`group:${id}`, name, 'group', '/budget', 'Group');
  for (const a of accounts ?? [])
    place(
      `account:${a.id}`,
      a.name,
      'account',
      `/books/${a.id}`,
      a.closed ? 'Account, closed' : 'Account'
    );
  for (const m of members ?? [])
    if (!m.me)
      place(
        `member:${m.userId}`,
        m.name ?? 'A member',
        'member',
        `/members/${m.userId}`,
        'Member'
      );
  for (const t of tags ?? [])
    place(
      `tag:${t.tag}`,
      `#${t.tag}`,
      'tag',
      `/analytics/tags/${encodeURIComponent(t.tag)}`,
      'Tag',
      false
    ); // A tag is its name. Thus the palette never keeps it.

  /**
   * Add a view to the choices.
   *
   * @param id - The ID of the view.
   * @param label - The text of the view.
   * @param path - The path of the view.
   * @param meta - The text after the label.
   * @returns The new number of choices.
   */
  const view = (id: string, label: string, path: string, meta: string) =>
    out.push({
      id,
      section: 'view',
      label,
      words: 'analytics view',
      meta,
      run: go(path),
      recent: true,
    });
  view('view:wide', 'Wide view', '/analytics/wide', 'Analytics');
  view('view:over', 'Over and under', '/analytics/over', 'Analytics');
  view('view:trends', 'Trends', '/analytics/trends', 'Analytics');
  view('view:pivot', 'Pivot', '/analytics/pivot', 'Analytics');
  view('view:tags', 'Tags', '/analytics/tags', 'Analytics');
  if (app.hasConsole && may(app, 'console'))
    view('view:sql', 'SQL console', SQL_PATH, 'Analytics');
  for (const h of live)
    view(
      `trend:${h.id}`,
      `Trends: ${h.name}`,
      `/analytics/trends/${h.id}`,
      'Analytics'
    );
  for (const x of savedViews(app) ?? [])
    if (x.path !== SQL_PATH || app.hasConsole)
      view(
        `saved:${x.id}`,
        x.name,
        viewHref(x),
        x.mine ? 'Your view' : `Shared by ${x.byName}`
      );
  return out;
}

const S = {
  all: [] as Choice[],
  q: '',
  open: [] as Section[],
  at: 0,
  ready: false,
};

/**
 * Open the command palette, and read its choices.
 *
 * The palette does not open in these conditions: the app is not ready, is
 * locked, shows a sheet, or has no workspace.
 *
 * @param app - The app.
 */
export function openPalette(app: App): void {
  if (app.status !== 'ready' || app.locked || app.sheet || !app.current) return;
  Object.assign(S, {all: [], q: '', open: [], at: 0, ready: false});
  app.openSheet(() => sheet(app));
  void choices(app)
    .catch(() => [] as Choice[])
    .then(all => {
      S.all = all;
      S.ready = true;
      app.requestUpdate();
    });
}

/**
 * Find the choices that the palette shows for the search text.
 *
 * With no search text, the palette shows the recent and common choices, and
 * "Search the Log". With search text, it adds "Search the Log for" to the
 * actions.
 *
 * @param app - The app.
 * @returns The choices in their parts, and all of them in one list.
 */
function shown(app: App): {parts: Array<Part<Choice>>; flat: Choice[]} {
  const q = S.q.trim();
  if (!q) {
    const search: Choice = {
      id: 'search',
      section: 'action',
      label: 'Search the Log',
      key: '/',
      /** Go to the Log, and put the focus on its search field. */
      run: () => {
        app.go('/');
        setTimeout(() =>
          document.querySelector<HTMLInputElement>('#log-search')?.focus()
        );
      },
    };
    const items = [...before(S.all, recentOf(app), COMMON), search];
    return {
      parts: [
        {
          section: 'action',
          found: items.map(item => ({item, marks: []})),
          more: 0,
        },
      ],
      flat: items,
    };
  }
  const parts = find(S.all, q, S.open);
  const search: Choice = {
    id: 'search-for',
    section: 'action',
    label: `Search the Log for "${q}"`,
    /**
     * Search the Log for the search text.
     *
     * @returns Undefined. `app.go` gives no value.
     */
    run: () => app.go(`/?q=${encodeURIComponent(q)}`),
  };
  const actions = parts.find(p => p.section === 'action');
  if (actions) actions.found.push({item: search, marks: []});
  else
    parts.unshift({
      section: 'action',
      found: [{item: search, marks: []}],
      more: 0,
    });
  return {parts, flat: parts.flatMap(p => p.found.map(f => f.item))};
}

/**
 * Do a choice. If the choice can be recent, keep it as recent.
 *
 * @param app - The app.
 * @param x - The choice.
 */
function pick(app: App, x: Choice): void {
  if (x.recent)
    localStorage.setItem(
      recentKey(app),
      JSON.stringify(remember(recentOf(app), x.id))
    );
  app.closeSheet();
  x.run();
}

/**
 * Underline the parts of a label that agree with the search text.
 *
 * @param label - The label.
 * @param marks - The start and the end of each part.
 * @returns The label with the lines.
 */
const underline = (
  label: string,
  marks: Array<[number, number]>
): TemplateResult => {
  const bits: Array<string | TemplateResult> = [];
  let i = 0;
  for (const [a, b] of marks) {
    bits.push(label.slice(i, a), html`<u>${label.slice(a, b)}</u>`);
    i = b;
  }
  bits.push(label.slice(i));
  return html`${bits}`;
};

/**
 * Show the command palette.
 *
 * @param app - The app.
 * @returns The palette.
 */
function sheet(app: App): TemplateResult {
  const {parts, flat} = shown(app);
  S.at = Math.min(S.at, Math.max(flat.length - 1, 0));
  /**
   * Move the selection with the arrow keys, or do the selected choice with
   * Enter.
   *
   * @param e - The keyboard event.
   */
  const key = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      S.at =
        (S.at + (e.key === 'ArrowDown' ? 1 : -1) + flat.length) %
        Math.max(flat.length, 1);
      app.requestUpdate();
      requestAnimationFrame(() =>
        document
          .querySelector('.palette [aria-selected=true]')
          ?.scrollIntoView({block: 'nearest'})
      );
    } else if (e.key === 'Enter' && flat[S.at]) {
      e.preventDefault();
      pick(app, flat[S.at]);
    }
  };
  let n = 0;
  return html`<div class="palette">
    <div class="palette-top"><label class="search"><ib-icon name="search"></ib-icon><input type="search" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-label="Search for an action, a place or a view"
      placeholder="Search for an action, a place or a view" autofocus .value=${S.q} aria-activedescendant=${flat.length ? `palette-${S.at}` : nothing}
      @input=${(e: Event) => {
        S.q = readers.fieldValue(e.target);
        S.at = 0;
        S.open = [];
        app.requestUpdate();
      }} @keydown=${key}></label>
      <button class="link palette-cancel" @click=${() => app.closeSheet()}>Cancel</button></div>
    <div id="palette-list" role="listbox" aria-label="Results">
      ${!S.ready ? html`<p class="help">Reading…</p>` : nothing}
      ${parts.map(
        p => html`<p class="day" role="presentation">${S.q.trim() ? HEADING[p.section] : 'Recent and common'}</p>
        ${p.found.map(f => {
          const i = n++;
          return html`<div class="palette-item" role="option" id="palette-${i}" aria-selected=${i === S.at ? 'true' : 'false'}
          @click=${() => pick(app, f.item)} @mousemove=${() => {
            if (S.at !== i) {
              S.at = i;
              app.requestUpdate();
            }
          }}>
          <span class="what">${underline(f.item.label, f.marks)}</span>${f.item.meta ? html`<span class="meta">${f.item.meta}</span>` : nothing}
          ${f.item.key ? html`<kbd>${f.item.key}</kbd>` : nothing}</div>`;
        })}
        ${
          p.more
            ? html`<button class="link palette-more" @click=${() => {
                S.open = [...S.open, p.section];
                app.requestUpdate();
              }}>and ${p.more} more</button>`
            : nothing
        }`
      )}
      ${S.ready && S.q.trim() && flat.length === 1 ? html`<p class="help">Nothing else matches.</p>` : nothing}
    </div></div>`;
}
