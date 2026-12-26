// The pivots and the tags (step 6, part 2).
// A pivot has rows, columns and a figure (6a, round 2 4a, 7b, 13a).
// The tag screens show each tag with its entries. The user can change the
// name of a tag, or remove it, on the entries that the user can change (9b).
// The device calculates all of this. The app keeps only the saved views.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../tallybound.ts';
import {call, error, loadKeyed, screenState} from '../util.ts';
import {isoDay, localDay, monthOf} from '../words.ts';
import {currencySymbol, formatAmount, minorUnits} from '../../money.ts';
import {BUDGET_FIGURES, COLS, FIGURES, ROWS} from '../../analytics.ts';
import {normTag} from '../../content.ts';
import {rangeChips, rangeWords, setParam} from './analytics.ts';
import {viewBar, type Numbers} from '../views.ts';
import {decimal} from '../../exports.ts';
import {entrySheet, may} from './entries.ts';
import {spendSheet} from './budget.ts';
import * as readers from '../../check.ts';

/** A pivot, as the engine calculates it. */
type Pivot = Result<'pivot'>;
/** The table for one currency in a pivot. */
type Table = Pivot['tables'][number];
/** A tag with its entries. */
type TagEntries = Result<'tagEntries'>;
/** An entry with a tag. */
type TagEntry = TagEntries['entries'][number];

/** The data that the pivot and tag screens keep while their path is open. */
type State = {
  key?: string;
  pivot?: Pivot;
  tags?: Result<'tags'>;
  tagged?: TagEntries;
};
const state = screenState<State>(() => ({}));
const optStr = readers.opt(readers.str);

/**
 * Read the search parameters of the URL.
 *
 * @returns The parameters.
 */
const params = () => new URLSearchParams(location.search);
/**
 * Make a link back to a screen.
 *
 * @param href - The path of the screen.
 * @param label - The text of the link.
 * @returns The link.
 */
const backTo = (href: string, label: string) =>
  html`<a class="back" href=${href}><ib-icon name="back"></ib-icon>${label}</a>`;

/**
 * Load the pivot for the search parameters of the URL.
 *
 * @param app - The app.
 * @returns The last pivot that loaded, or `undefined` if no pivot loaded yet.
 */
function loadPivot(app: App): Pivot | undefined {
  const v = state(app);
  loadKeyed(
    app,
    v,
    location.search,
    () => call('pivot', app.current, Object.fromEntries(params()), localDay()),
    x => {
      v.pivot = x;
    }
  );
  return v.pivot;
}

/**
 * Make the label of a column.
 *
 * @param k - The key of the column.
 * @param by - "month", "quarter" or "year".
 * @returns The label, or "" for a different value of `by`.
 */
const colLabel = (k: string, by: string) =>
  by === 'month'
    ? monthOf(k)
    : by === 'quarter'
      ? `${k.slice(5)} ${k.slice(0, 4)}`
      : by === 'year'
        ? k
        : '';

/**
 * Show the pivot screen.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function pivot(app: App): TemplateResult {
  const p = loadPivot(app);
  const back = backTo('/analytics', 'Analytics');
  if (!p) return html`${back}${error(app.error)}`;
  /**
   * Make a select box that changes a search parameter.
   *
   * @param k - The name of the parameter.
   * @param label - The label of the box.
   * @param list - The options, as pairs of a value and a label.
   * @param val - The selected value.
   * @returns The select box.
   */
  const sel = (
    k: string,
    label: string,
    list: Array<[string, string]>,
    val: string
  ) => html`<label class="field"><span>${label}</span><select @change=${(e: Event) => setParam(app, k, readers.elementOf(e.target, HTMLSelectElement).value || null)}>
    ${list.map(([key, l]) => html`<option value=${key} ?selected=${key === val}>${l}</option>`)}</select></label>`;
  const o = p.options;
  const fig = FIGURES.find(([k]) => k === p.fig)![1];
  /**
   * Show the figure of a cell.
   *
   * For the figure "over", the text tells "over" or "under".
   *
   * @param n - The number, or `null`.
   * @param t - The table, which gives the currency.
   * @returns The figure, or "" for `null`.
   */
  const fmt = (n: number | null, t: Table) =>
    n === null
      ? ''
      : p.fig === 'count'
        ? String(n)
        : p.fig === 'over'
          ? html`<span class="amt ${n < 0 ? 'over' : ''}">${formatAmount(Math.abs(n), t.currency, t.minor)} ${n < 0 ? 'over' : 'under'}</span>`
          : formatAmount(n, t.currency, t.minor);
  const cols = p['cols_'];
  /**
   * Give the figure of a cell as a number for the CSV.
   *
   * @param n - The number, or `null`.
   * @param t - The table, which gives the minor units.
   * @returns The count, the amount as a decimal, or `null`.
   */
  const num = (n: number | null, t: Table) =>
    n === null ? null : p.fig === 'count' ? n : decimal(n, t.minor);
  const many = cols.length > 1;
  /**
   * Show the table for one currency.
   *
   * @param t - The table.
   * @returns The table.
   */
  const table = (
    t: Table
  ) => html`${p.tables.length > 1 ? html`<p class="sub-h">In ${t.currency}</p>` : nothing}
    <div class="numbers wide" tabindex="0" role="region" aria-label="${fig}, by ${ROWS.find(([k]) => k === p.rows)![1].toLowerCase()}"><table>
    <thead><tr><th scope="col">${ROWS.find(([k]) => k === p.rows)![1]}</th>${many ? cols.map(c => html`<th scope="col">${colLabel(c, p.cols)}</th>`) : nothing}<th scope="col">${many ? 'All' : fig}</th></tr></thead>
    <tbody>${t.rows.map(r => html`<tr><th scope="row">${r.colour ? html`<i class="dot g-${r.colour}"></i>` : nothing}${r.label}</th>${many ? r.cells.map(n => html`<td>${fmt(n, t)}</td>`) : nothing}<td>${fmt(r.total, t)}</td></tr>`)}</tbody>
    <tfoot><tr><th scope="row">All</th>${many ? t.foot.cells.map(n => html`<td>${fmt(n, t)}</td>`) : nothing}<td>${fmt(t.foot.total, t)}</td></tr></tfoot></table></div>`;
  const twice =
    p.rows === 'tag' ||
    ((p.rows === 'account' || p.rows === 'whose') &&
      (p.fig === 'moved' || p.fig === 'count'));
  return html`${back}<h1 class="title">Pivot</h1><p class="lede">${fig}, ${rangeWords(p)}${p.in === 'main' ? `, in ${currencySymbol(p.main ?? '')}, as one total` : ''}</p>
    <div class="group">${sel('rows', 'Rows', ROWS, p.rows)}${sel('cols', 'Columns', COLS, p.cols)}${sel('fig', 'Figure', FIGURES, p.fig)}</div>
    ${rangeChips(app, p)}
    ${
      p.main &&
      p.fig !== 'count' &&
      (p.in === 'main' || p.currencies.some(c => c !== p.main))
        ? html`<div class="chips" role="radiogroup" aria-label="Currency"><label><input type="radio" name="cur" .checked=${p.in !== 'main'} @change=${() => setParam(app, 'in', null)}><span>By currency</span></label>
      <label><input type="radio" name="cur" .checked=${p.in === 'main'} @change=${() => setParam(app, 'in', 'main')}><span>In ${currencySymbol(p.main)}, as one total</span></label></div>`
        : nothing
    }
    <details class="filters" ?open=${['group', 'head', 'account', 'tag'].some(k => params().get(k))}><summary>Filters</summary><div class="group">
      ${sel('group', 'Group', [['', 'Every group'], ...o.groups.map((g): [string, string] => [g.id, g.name])], params().get('group') ?? '')}
      ${sel('head', 'Budget head', [['', 'Every budget head'], ...o.heads.map((h): [string, string] => [h.id, h.name])], params().get('head') ?? '')}
      ${sel('account', 'Account', [['', 'Every account'], ...o.accounts.map((a): [string, string] => [a.id, a.name])], params().get('account') ?? '')}
      ${o.tags.length ? sel('tag', 'Tag', [['', 'Any tag'], ...o.tags.map((t): [string, string] => [t, `#${t}`])], params().get('tag') ?? '') : nothing}</div></details>
    ${viewBar(app, {
      name: 'Pivot',
      csv: (): Numbers => ({
        columns: [
          ROWS.find(([k]) => k === p.rows)![1],
          ...(many ? cols.map(c => colLabel(c, p.cols)) : []),
          many ? 'All' : fig,
          'Currency',
        ],
        rows: p.tables.flatMap(t =>
          [...t.rows, {label: 'All', ...t.foot}].map(r => [
            r.label,
            ...(many ? r.cells : []).map(n => num(n, t)),
            num(r.total, t),
            p.fig === 'count' ? '' : t.currency,
          ])
        ),
      }),
    })}
    ${p.blank ? html`<p class="help">${fig} belongs to budget heads: pick rows by group or budget head to see it.</p>` : nothing}
    ${!p.tables.length && !p.blank ? html`<p class="help">Nothing to count in ${rangeWords(p)}.</p>` : nothing}
    ${p.tables.map(table)}
    ${twice && p.tables.length ? html`<p class="help">${p.rows === 'tag' ? 'An entry with two tags counts under each' : 'A transfer counts under both its accounts'}. The totals count it once.</p>` : nothing}
    ${BUDGET_FIGURES.includes(p.fig) && ['account', 'tag'].some(k => params().get(k)) ? html`<p class="help">The account and tag filters do not apply to ${fig}: it is the figure of the budget head.</p>` : nothing}
    ${p.missing ? html`<p class="help">${p.missing === 1 ? '1 entry or month has' : `${p.missing} entries or months have`} no ${currencySymbol(p.main ?? '')} amount, so ${p.missing === 1 ? 'it is' : 'they are'} not in the totals.</p>` : nothing}
    ${error(app.error)}`;
}

// --- Tags --------------------------------------------------------------------

/**
 * Show the list of tags.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function tagList(app: App): TemplateResult {
  const v = state(app);
  loadKeyed(
    app,
    v,
    app.current,
    () => call('tags', app.current),
    x => {
      v.tags = x;
    }
  );
  const list = v.tags;
  return html`${backTo('/analytics', 'Analytics')}<h1 class="title">Tags</h1><p class="lede">On spends, refunds, transfers and income</p>
    ${
      !list
        ? nothing
        : list.length
          ? html`<div class="group">${list.map(
              t => html`<a class="kv member" href="/analytics/tags/${encodeURIComponent(t.tag)}"><span class="tags-line">#${t.tag}</span>
      <span class="meta">${t.count === 1 ? '1 entry' : `${t.count} entries`}</span></a>`
            )}</div>`
          : html`<p class="help">No entry has a tag yet. Add them on a spend, a refund, a transfer or income.</p>`
    }
    ${error(app.error)}`;
}

/**
 * Show the page of one tag, with its entries.
 *
 * @param app - The app.
 * @returns The page.
 */
export function tagPage(app: App): TemplateResult {
  const v = state(app);
  const tag = decodeURIComponent(app.path.split('/')[3] ?? '');
  loadKeyed(
    app,
    v,
    `${app.current}:${tag}`,
    () => call('tagEntries', app.current, tag),
    x => {
      v.tagged = x;
    }
  );
  const back = backTo('/analytics/tags', 'Tags');
  const t = v.tagged;
  if (!t || t.tag !== tag) return html`${back}${error(app.error)}`;
  const entries = t.entries;
  /**
   * Find the function that opens the sheet of an entry.
   *
   * @param e - The entry.
   * @returns The function, or `null` if the user cannot change the entry.
   */
  const open = (e: TagEntry) =>
    may(app, e.type, 'update')
      ? () =>
          void (e.type === 'spend' || e.type === 'refund'
            ? spendSheet(app, e.type, e)
            : e.type === 'transfer' || e.type === 'income'
              ? entrySheet(app, e.type, e)
              : undefined)
      : null;
  /**
   * Show the row of one entry.
   *
   * @param e - The entry.
   * @returns The row. It is a button if the user can change the entry.
   * @throws Malformed if a field has an incorrect type.
   */
  const row = (e: TagEntry) => {
    const icon =
      e.type === 'transfer' ? 'swap' : e.type === 'spend' ? 'cart' : 'in';
    const note = optStr(e.note, 'note');
    const inner = html`<span class="ico neutral"><ib-icon name=${icon}></ib-icon></span><span><span class="what">${note || entryWhat(e)}</span><span class="meta">${isoDay(readers.str(e.date, 'date'))}. ${e.type === 'income' ? 'Income' : e.type === 'transfer' ? 'Transfer' : e.type === 'refund' ? 'Refund' : 'Spend'}${note ? `, ${entryWhat(e)}` : ''}</span></span>
      <span class="amt">${e.currency ? formatAmount(readers.num(e.amount, 'amount'), e.currency, minorUnits(e.currency)) : ''}</span>`;
    const go = open(e);
    return go
      ? html`<button class="item" @click=${go}>${inner}</button>`
      : html`<div class="item">${inner}</div>`;
  };
  return html`${back}<h1 class="title tags-line">#${tag}</h1><p class="lede">${entries.length === 1 ? '1 entry' : `${entries.length} entries`}</p>
    ${
      t.mine
        ? html`<div class="viewbar"><button class="pill quiet" @click=${() => renameSheet(app, t)}>Rename</button>
      <button class="pill quiet" @click=${() => removeSheet(app, t)}>Remove from every entry</button></div>`
        : nothing
    }
    ${t.mine && t.mine < entries.length ? html`<p class="help">You can change ${t.mine} of them. ${entries.length - t.mine === 1 ? 'The other keeps' : 'The rest keep'} it.</p>` : nothing}
    ${entries.length ? html`<div class="list">${entries.map(row)}</div>` : html`<p class="help">No entry has it now.</p>`}
    ${error(app.error)}`;
}

/**
 * Tell the topic of an entry with a tag.
 *
 * The topic is the two accounts of a transfer, or the budget head or the
 * account of the entry.
 *
 * @param e - The entry.
 * @returns The topic, in words.
 */
const entryWhat = (e: TagEntry) =>
  e.type === 'transfer'
    ? `${e.fromName ?? 'An account'} to ${e.toName ?? 'an account'}`
    : (e.headName ?? e.accountName ?? '');

/**
 * Make the text that tells the result of a change to a tag.
 *
 * @param r - The number of entries that changed, and the number of entries
 *   that the user cannot change.
 * @param what - The first words, for example "Renamed #a to #b".
 * @returns The text.
 */
const doneWords = (r: {changed: number; left: number}, what: string) =>
  `${what} on ${r.changed === 1 ? '1 entry' : `${r.changed} entries`}.${r.left ? ` ${r.left === 1 ? '1 that you cannot change keeps' : `${r.left} that you cannot change keep`} it.` : ''}`;

/**
 * Open the sheet that changes the name of a tag.
 *
 * @param app - The app.
 * @param t - The tag with its entries.
 */
function renameSheet(app: App, t: TagEntries): void {
  const v = {to: t.tag, done: ''};
  /**
   * Change the name of the tag on the entries, and then show the result.
   *
   * If the name does not change, the function closes the sheet.
   *
   * @returns The result of `app.run`.
   */
  const save = () =>
    app.run(async () => {
      const to = normTag(v.to);
      if (!to) throw new Error('Type a tag: letters, numbers and hyphens');
      if (to === t.tag) {
        app.closeSheet();
        return;
      }
      const r = await call('retag', app.current, t.tag, to);
      v.done = doneWords(r, `Renamed #${t.tag} to #${to}`);
      app.generation++;
      app.openSheet(
        () =>
          html`<h2 class="title small">Renamed</h2><p>${v.done}</p><div class="actions"><button class="pill" @click=${() => {
            app.closeSheet();
            app.go(`/analytics/tags/${encodeURIComponent(to)}`);
          }}>Open #${to}</button></div>`
      );
    });
  app.openSheet(
    () => html`<h2 class="title small">Rename #${t.tag}</h2>
    <div class="group"><label class="field"><span>New name</span><input .value=${v.to} @input=${(
      e: Event
    ) => {
      v.to = readers.fieldValue(e.target);
      app.requestUpdate();
    }}></label></div>
    <p class="help">${normTag(v.to) && normTag(v.to) !== v.to.trim() ? `Saved as #${normTag(v.to)}. ` : ''}If a tag with that name exists, the two tags merge. Each entry changes, and the Log shows it.</p>
    ${error(app.error)}${app.online ? nothing : html`<p class="help">You are offline. You must have a connection to rename it.</p>`}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy || !app.online} @click=${save}>Rename</button></div>`
  );
}

/**
 * Open the sheet that removes a tag from all the entries that the user can
 * change.
 *
 * @param app - The app.
 * @param t - The tag with its entries.
 */
function removeSheet(app: App, t: TagEntries): void {
  /**
   * Remove the tag from the entries that the user can change, and then show
   * the result.
   *
   * @returns The result of `app.run`.
   */
  const remove = () =>
    app.run(async () => {
      const r = await call('retag', app.current, t.tag, null);
      app.generation++;
      app.openSheet(
        () =>
          html`<h2 class="title small">Removed</h2><p>${doneWords(r, `Took #${t.tag} off`)}</p><div class="actions"><button class="pill" @click=${() => {
            app.closeSheet();
            app.go('/analytics/tags');
          }}>Tags</button></div>`
      );
    });
  app.openSheet(
    () => html`<h2 class="title small">Remove #${t.tag} from every entry?</h2>
    <p>tallybound removes it from ${t.mine === 1 ? 'the 1 entry' : `the ${t.mine} entries`} that you can change. Each entry changes, and the Log shows it.</p>
    ${error(app.error)}${app.online ? nothing : html`<p class="help">You are offline. You must have a connection to remove it.</p>`}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it</button><button class="pill danger" ?disabled=${app.busy || !app.online} @click=${remove}>Remove</button></div>`
  );
}
