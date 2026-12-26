// Analytics (step 6, part 1). This file holds the screens "Wide view",
// "Over and under" and "Trends", for a range of budget months. Each screen
// shows the amounts by currency, or all of them in the main currency.
// Decisions: round 1, 2a–7a and 17a. Round 2, 1a–3a and 7a. PR 1, 1a–8a.
// The device calculates the data. Tallybound does not keep the results.
import {html, nothing, svg, type TemplateResult} from 'lit';
import {may} from './entries.ts';
import type {App} from '../app.ts';
import type {Result} from '../../tallybound.ts';
import {call, error, loadKeyed, screenState, sentence} from '../util.ts';
import {localDay, monthOf, monthWord} from '../words.ts';
import {currencySymbol, formatAmount} from '../../money.ts';
import {
  isMonthly,
  longTerm,
  PRESETS,
  totals,
  yearsOf,
  type Row,
  type Totals,
} from '../../analytics.ts';
import {headEntryRow} from './budget.ts';
import {viewBar, viewList, type Numbers} from '../views.ts';
import {decimal} from '../../exports.ts';
import * as readers from '../../check.ts';

/** The data that the engine gives for `analytics`, for a range of months. */
type Data = Result<'analytics'>;
/** The months of a budget head, as `analytics` gives them. */
type AHead = Data['heads'][number];
/** A month of a budget head, as the sheet of the month shows it. */
type HeadMonth = Result<'headMonth'>;
/** A range of months: the key of a preset, and the first and last month. */
type Range = {range: string; from: string; to: string};

/**
 * The data that the analytics screens keep while their path is open: the data
 * from the engine, and the positions in the charts and tables.
 */
type State = {
  key?: string;
  data?: Data;
  scrolledTo?: string;
  at?: number;
  hover?: number | null;
  numbers?: boolean;
};
const state = screenState<State>(() => ({}));

/**
 * Get the CSS class for the color of a group.
 *
 * @param g - The group, if there is one.
 * @returns The class, for example "g-neutral" if the group has no color.
 * @throws `Malformed` if the `colour` of the group is not text.
 */
const gc = (g?: Readonly<Record<string, unknown>>) =>
  `g-${readers.opt(readers.str)(g?.colour, 'colour') ?? 'neutral'}`;
/**
 * Write the short name of a month, for example "Jan".
 *
 * @param ym - The month, as "YYYY-MM".
 * @returns The short name of the month.
 */
const short = (ym: string) =>
  new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 1).toLocaleDateString(
    'en-GB',
    {month: 'short'}
  );
/**
 * Read the parameters in the address of the page.
 *
 * @returns The parameters.
 */
const params = () => new URLSearchParams(location.search);
/**
 * Write a range of months as words.
 *
 * @param a - The range: the first month and the last month.
 * @returns The month if the range has one month, or "<first> to <last>".
 */
export const rangeWords = (a: {from: string; to: string}): string =>
  a.from === a.to ? monthOf(a.from) : `${monthOf(a.from)} to ${monthOf(a.to)}`;

/**
 * Keep a parameter, such as the range or the currency switch, in the address.
 *
 * Thus Back and a link keep the parameter. The screen then loads its data
 * again.
 *
 * @param app - The app.
 * @param k - The name of the parameter.
 * @param val - The value, or null to remove the parameter.
 */
export function setParam(app: App, k: string, val: string | null): void {
  const p = params();
  if (val === null) p.delete(k);
  else p.set(k, val);
  history.replaceState(
    null,
    '',
    `${location.pathname}${p.size ? `?${p}` : ''}`
  );
  state(app).key = '';
  app.requestUpdate();
}

/**
 * Load the analytics data for the range in the address.
 *
 * @param app - The app.
 * @returns The data, or `undefined` while the data loads.
 */
function load(app: App): Data | undefined {
  const v = state(app);
  const range = params().get('range');
  loadKeyed(
    app,
    v,
    `${range}`,
    () => call('analytics', app.current, range, localDay()),
    x => {
      v.data = x;
    }
  );
  return v.data;
}

/**
 * The currency that a view shows: the currency of some budget heads, or the
 * main currency with all the amounts added together (7a).
 */
type Cur = {code: string; minor: number; main: boolean};
/**
 * Find the currency that a view shows, from the address.
 *
 * @param a - The analytics data.
 * @returns The currency of the view.
 */
function curOf(a: Data): Cur {
  const want = params().get('in');
  if (want === 'main' && a.main)
    return {code: a.main, minor: a.mainMinor, main: true};
  const code =
    want !== null && a.currencies.includes(want)
      ? want
      : (a.currencies[0] ?? a.main ?? '');
  const h = a.heads.find(x => x.currency === code);
  return {code, minor: h?.minor ?? a.mainMinor, main: false};
}
/**
 * Find the budget heads that a view shows in a currency.
 *
 * @param a - The analytics data.
 * @param c - The currency of the view.
 * @returns All the budget heads for the main currency, or the budget heads in
 * the currency.
 */
const rowsIn = (a: Data, c: Cur): AHead[] =>
  a.heads.filter(h => c.main || h.currency === c.code);
/**
 * Format an amount in its currency.
 *
 * @param n - The amount, in the smallest unit of the currency.
 * @param c - The currency of the view, or a budget head with its currency.
 * @returns The amount as text, for example "₹1,500.00".
 */
const money = (n: number, c: Cur | {currency: string; minor: number}) =>
  formatAmount(n, 'code' in c ? c.code : c.currency, c.minor);
/**
 * Write an amount as a decimal number, for a CSV file.
 *
 * @param n - The amount in the smallest unit, or null.
 * @param c - The number of decimal places.
 * @returns The decimal number, or null if there is no amount.
 */
const dec = (n: number | null, c: {minor: number}) =>
  n === null ? null : decimal(n, c.minor);

/**
 * Make a picture of a chart, as SVG text (11a).
 *
 * The picture has its colors in it, because the styles of the page do not go
 * with it.
 *
 * @param el - The chart, or null.
 * @returns The SVG text, or "" if there is no chart.
 * @throws Malformed if the copy is not an SVG element.
 */
export function svgOf(el: SVGSVGElement | null): string {
  if (!el) return '';
  const copy = readers.elementOf(el.cloneNode(true), SVGSVGElement);
  copy.querySelector('.tip')?.remove();
  copy.querySelector('.cross')?.remove();
  const from = [el, ...el.querySelectorAll('*')];
  [copy, ...copy.querySelectorAll('*')].forEach((x, i) => {
    const st = getComputedStyle(from[i] as Element);
    for (const k of [
      'fill',
      'stroke',
      'stroke-width',
      'stroke-dasharray',
      'stroke-linecap',
      'font-family',
      'font-size',
      'opacity',
    ])
      readers
        .elementOf(x, SVGElement)
        .style.setProperty(k, st.getPropertyValue(k));
  });
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  return new XMLSerializer().serializeToString(copy);
}
/**
 * Show a difference as an amount "over" or "under".
 *
 * @param n - The amount "under". A value less than 0 is an amount "over".
 * @param c - The currency of the view.
 * @returns The amount with "over" or "under".
 */
const overWords = (n: number, c: Cur) =>
  n < 0
    ? html`<span class="amt over">${money(-n, c)} over</span>`
    : html`<span class="amt">${money(n, c)} under</span>`;

/**
 * Show the chips for the range: the presets, or the months that the user
 * selected (round 2, 7a).
 *
 * Each view and a pivot use the same chips.
 *
 * @param app - The app.
 * @param a - The range.
 * @returns The chips.
 */
export function rangeChips(app: App, a: Range): TemplateResult {
  const custom = !PRESETS.some(([k]) => k === a.range);
  return html`<div class="chips" role="radiogroup" aria-label="Months">${PRESETS.map(
    ([
      k,
      label,
    ]) => html`<label><input type="radio" name="range" .checked=${a.range === k}
      @change=${() => setParam(app, 'range', k === '12' ? null : k)}><span>${label}</span></label>`
  )}
      <label><input type="radio" name="range" .checked=${custom} @click=${() => rangeSheet(app, a)}><span>${custom ? rangeWords(a) : 'Pick months…'}</span></label></div>`;
}

/**
 * Show the controls of a view.
 *
 * The controls are the chips for the range, and the chips for the currency if
 * the view can show more than one currency.
 *
 * @param app - The app.
 * @param a - The analytics data.
 * @param c - The currency of the view.
 * @returns The controls.
 */
function controls(app: App, a: Data, c: Cur): TemplateResult {
  const others =
    a.currencies.length > 1 || (a.main && a.currencies[0] !== a.main);
  return html`${rangeChips(app, a)}
    ${
      others
        ? html`<div class="chips" role="radiogroup" aria-label="Currency">${a.currencies.map(
            code => html`<label><input type="radio" name="cur" .checked=${!c.main && c.code === code}
        @change=${() => setParam(app, 'in', code)}><span>${code}</span></label>`
          )}
      ${a.main ? html`<label><input type="radio" name="cur" .checked=${c.main} @change=${() => setParam(app, 'in', 'main')}><span>In ${currencySymbol(a.main)}, as one total</span></label>` : nothing}</div>`
        : nothing
    }`;
}

/**
 * Open a sheet to select the first month and the last month of a range.
 *
 * @param app - The app.
 * @param a - The range at this time.
 */
function rangeSheet(app: App, a: Range): void {
  const v = {from: a.from, to: a.to, problem: ''};
  /**
   * Set the range from the sheet, and close the sheet.
   *
   * If a month is not there, or the first month is after the last month, the
   * sheet shows a problem and stays open.
   */
  const save = () => {
    if (!v.from || !v.to || v.from > v.to) {
      v.problem = 'Pick a first month before the last.';
      app.requestUpdate();
      return;
    }
    app.closeSheet();
    setParam(app, 'range', `${v.from}..${v.to}`);
  };
  app.openSheet(
    () => html`<h2 class="title small">Pick months</h2>
    <div class="fields"><label class="field"><span>From</span><input type="month" .value=${v.from} @input=${(
      e: Event
    ) => {
      v.from = readers.fieldValue(e.target);
    }}></label>
      <label class="field"><span>To</span><input type="month" .value=${v.to} @input=${(
        e: Event
      ) => {
        v.to = readers.fieldValue(e.target);
      }}></label></div>
    ${v.problem ? html`<p class="help bad" role="alert">${v.problem}</p>` : nothing}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" @click=${save}>Show them</button></div>`
  );
}

/**
 * Show the note "left out" (7a).
 *
 * The note tells the number of entries that have no amount in the main
 * currency. It also tells the number of budget heads that have no amount in
 * it at all.
 *
 * @param t - The totals for each month.
 * @param c - The currency of the view.
 * @returns The note, or `nothing` if the view is not in the main currency or
 * if no entry or budget head is left out.
 */
function missingNote(t: Totals[], c: Cur): TemplateResult | typeof nothing {
  const n = t.reduce((s, x) => s + x.missing, 0);
  return c.main && n
    ? html`<p class="help">${n === 1 ? '1 entry or budget head has' : `${n} entries or budget heads have`} no ${currencySymbol(c.code)} amount, so ${n === 1 ? 'it is' : 'they are'} not in the totals.</p>`
    : nothing;
}
/**
 * Change a budget head from analytics to a row for `totals`.
 *
 * @param h - The budget head.
 * @returns The row.
 */
const asRow = (h: AHead): Row => ({kind: h.kind, cells: h.cells, main: h.main});

// --- The list ----------------------------------------------------------------

/**
 * Show a link in the Analytics list.
 *
 * @param href - The address of the link.
 * @param what - The name of the item.
 * @param meta - The small line below the name.
 * @returns The link.
 */
const item = (href: string, what: string, meta: string) =>
  html`<a class="kv member" href=${href}><span>${what}<span class="meta">${meta}</span></span><ib-icon name="back" class="flip"></ib-icon></a>`;

/**
 * Show the Analytics list.
 *
 * The list has the views, the pivot, the tags, the SQL console if you can use
 * it, and the saved views.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function analytics(app: App): TemplateResult {
  return html`<h1 class="title">Analytics</h1><p class="lede">Calculated on this device from what you can see</p>
    <div class="group">${item('/analytics/wide', 'Wide view', 'Every budget head, month by month')}
      ${item('/analytics/over', 'Over and under', 'Monthly heads, month by month and by year')}
      ${item('/analytics/trends', 'Trends', "Each head's spends against what it got")}
      ${item('/analytics/pivot', 'Pivot', 'Pick the rows, the columns and the figure')}
      ${item('/analytics/tags', 'Tags', 'Every tag, and the entries with it')}
      ${app.hasConsole && may(app, 'console') ? item('/analytics/sql', 'SQL console', 'Ask your own questions, in SQL') : nothing}</div>
    ${viewList(app, item)}`;
}

const back = html`<a class="back" href="/analytics"><ib-icon name="back"></ib-icon>Analytics</a>`;
/**
 * Show a note if no budget head has a month in the range.
 *
 * @param a - The analytics data.
 * @returns The note, or `nothing` if a budget head has a month in the range.
 */
const empty = (a: Data) =>
  !a.heads.length
    ? html`<p class="help">No budget head has a month in ${rangeWords(a)}.</p>`
    : nothing;

// --- The wide view (3b, 17a) -------------------------------------------------

type Fig = 'spent' | 'got' | 'left';
const FIGS: Fig[] = ['spent', 'got', 'left'];
/**
 * Find the value of one figure for a budget head in one month.
 *
 * @param h - The budget head.
 * @param i - The index of the month.
 * @param fig - The figure: "spent", "got" or "left".
 * @param c - The currency of the view.
 * @returns The amount, or null if the budget head has no data for the month.
 * In the main currency, null also if "spent" has no amount, and "missing" if
 * "got" has no amount.
 */
function cellValue(
  h: AHead,
  i: number,
  fig: Fig,
  c: Cur
): number | null | 'missing' {
  const x = h.cells[i];
  if (!x) return null;
  if (!c.main) return x[fig];
  const m = h.main[i];
  if (fig === 'got') return m?.got ?? 'missing';
  return m?.spent ?? null;
}

/**
 * Show the name of a budget head in the wide view, with the month that it
 * closed or stopped.
 *
 * @param h - The budget head.
 * @returns The label.
 */
const headLabel = (h: AHead) =>
  html`${h.name}${h.closed ? html`<span class="meta">${h.closed.how === 'close' ? 'Closed' : 'Stopped'} in ${monthWord(h.closed.name)}</span>` : nothing}`;

/**
 * Show the wide view: each budget head, month by month.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function wideView(app: App): TemplateResult {
  const a = load(app);
  if (!a) return html`${back}${error(app.error)}`;
  const v = state(app);
  const c = curOf(a);
  const asked = params().get('fig') ?? 'spent';
  const fig: Fig =
    c.main && asked === 'left'
      ? 'spent'
      : (FIGS.find(f => f === asked) ?? 'spent');
  const heads = rowsIn(a, c);
  const byId = new Map(heads.map(h => [h.id, h]));
  const t = totals(heads.map(asRow), a.months.length, c.main);
  const seg = html`<div class="seg" role="radiogroup" aria-label="Figure">${FIGS.filter(
    f => !c.main || f !== 'left'
  ).map(
    f => html`<label>
    <input type="radio" name="fig" .checked=${fig === f} @change=${() => setParam(app, 'fig', f === 'spent' ? null : f)}><span>${f === 'spent' ? 'Spent' : f === 'got' ? 'Got' : 'Left'}</span></label>`
  )}</div>`;
  /**
   * Write the value of a cell of the wide view.
   *
   * @param h - The budget head.
   * @param i - The index of the month.
   * @returns The amount, "Paused", "No amount", or "" if the budget head has
   * no data for the month. In the main currency, also "" if "spent" has no
   * amount in the main currency.
   */
  const show = (h: AHead, i: number) => {
    const x = cellValue(h, i, fig, c);
    if (x === null) return '';
    if (h.cells[i]?.paused && fig === 'got') return 'Paused';
    return x === 'missing' ? 'No amount' : money(x, c.main ? c : h);
  };
  const label = headLabel;
  /**
   * Find if a budget head has data for a month.
   *
   * @param i - The index of the month.
   * @returns `true` if one or more budget heads have data for the month.
   */
  const any = (i: number) => heads.some(h => h.cells[i]);
  /**
   * Calculate the total of the figure for a month, for the foot of the table.
   *
   * @param i - The index of the month.
   * @returns The total.
   */
  const foot = (i: number) =>
    fig === 'spent'
      ? t[i].spent
      : fig === 'got'
        ? t[i].got
        : heads.reduce((s, h) => s + (h.cells[i]?.left ?? 0), 0);
  const groups = a.groups
    .map(g => ({
      ...g,
      rows: g.heads.flatMap(id => {
        const h = byId.get(id);
        return h ? [h] : [];
      }),
    }))
    .filter(g => g.rows.length);
  const lap = html`<div class="numbers wide lap-b" tabindex="0" role="region" aria-label="Every budget head, month by month"><table>
    <thead><tr><th scope="col">Budget head</th>${a.months.map(m => html`<th scope="col">${short(m)}</th>`)}</tr></thead>
    <tbody>${groups.map(
      g => html`<tr class="g-row"><th scope="rowgroup" colspan=${a.months.length + 1}><i class="dot ${gc(g)}"></i>${g.name}</th></tr>
      ${g.rows.map(
        h =>
          html`<tr><th scope="row">${label(h)}</th>${a.months.map(
            (m, i) =>
              html`<td>${
                h.cells[i]
                  ? html`<button class="cell" aria-label="${h.name}, ${monthWord(m)}" @click=${() => monthSheet(app, h, m)}>${show(h, i)}</button>`
                  : ''
              }</td>`
          )}</tr>`
      )}`
    )}</tbody>
    <tfoot><tr><th scope="row">${fig === 'spent' ? 'Spent' : fig === 'got' ? 'Got' : 'Left'}</th>${t.map((cell, i) => html`<td>${any(i) ? money(foot(i), c) : ''}</td>`)}</tr>
      <tr><th scope="row">Monthly heads</th>${t.map((x, i) => html`<td>${any(i) && heads.some(h => isMonthly(h.kind) && h.cells[i]) ? overWords(x.under, c) : ''}</td>`)}</tr></tfoot></table></div>`;
  latest(app);
  // On a phone, the screen shows one month at a time (3b). It shows the last
  // month first.
  const at = Math.min(v.at ?? a.months.length - 1, a.months.length - 1);
  const phone = html`<div class="ph-b"><div class="chips scroll" role="radiogroup" aria-label="Month">${a.months.map(
    (m, i) => html`<label><input type="radio" name="month"
      .checked=${i === at} @change=${() => {
        v.at = i;
        app.requestUpdate();
      }}><span>${short(m)}${m.slice(0, 4) !== a.now.slice(0, 4) ? ` ${m.slice(2, 4)}` : ''}</span></label>`
  )}</div>
    ${groups
      .filter(g => g.rows.some(h => h.cells[at]))
      .map(
        g => html`<p class="day"><i class="dot ${gc(g)}"></i>${g.name}</p><div class="group">
      ${g.rows.filter(h => h.cells[at]).map(h => html`<button class="kv draft-row" @click=${() => monthSheet(app, h, a.months[at])}><span>${label(h)}</span><span class="amt">${show(h, at)}</span></button>`)}</div>`
      )}
    ${
      t[at]
        ? html`<div class="group"><div class="kv"><span>${fig === 'spent' ? 'Spent' : fig === 'got' ? 'Got' : 'Left'}</span><span class="amt">${money(foot(at), c)}</span></div>
      <div class="kv"><span>Monthly heads</span>${overWords(t[at].under, c)}</div></div>`
        : nothing
    }</div>`;
  return html`${back}<h1 class="title">Wide view</h1><p class="lede">${rangeWords(a)}, in ${c.main ? `${currencySymbol(c.code)}, as one total` : c.code}</p>
    ${controls(app, a, c)}${seg}${viewBar(app, {
      name: 'Wide view',
      csv: (): Numbers => ({
        columns: ['Group', 'Budget head', ...a.months, 'Currency'],
        rows: [
          ...groups.flatMap(g =>
            g.rows.map(h => [
              g.name,
              h.name,
              ...a.months.map((month, i) => {
                const x = cellValue(h, i, fig, c);
                return typeof x === 'number' ? dec(x, c.main ? c : h) : null;
              }),
              c.main ? c.code : h.currency,
            ])
          ),
          [
            '',
            fig === 'spent' ? 'Spent' : fig === 'got' ? 'Got' : 'Left',
            ...t.map((cell, i) => (any(i) ? dec(foot(i), c) : null)),
            c.code,
          ],
        ],
      }),
    })}${empty(a)}${heads.length ? html`${lap}${phone}` : nothing}${missingNote(t, c)}${error(app.error)}`;
}

/**
 * Scroll the wide table to its right end, to show the latest months.
 *
 * This occurs only one time for each load.
 *
 * @param app - The app.
 */
function latest(app: App): void {
  const v = state(app);
  if (v.scrolledTo === v.key) return;
  v.scrolledTo = v.key;
  requestAnimationFrame(() => {
    for (const el of document.querySelectorAll<HTMLElement>(
      '.numbers.wide.lap-b, .chips.scroll'
    ))
      el.scrollLeft = el.scrollWidth;
  });
}

/**
 * Open the sheet for one month of a budget head (17a).
 *
 * The sheet shows the amounts that the budget head got, spent and has left,
 * and its entries. "Open in the Log" shows the Log with only these entries.
 *
 * @param app - The app.
 * @param h - The budget head.
 * @param name - The month.
 */
function monthSheet(app: App, h: AHead, name: string): void {
  let m: HeadMonth | null = null;
  let problem = '';
  void call('headMonth', app.current, h.id, name, localDay()).then(
    x => {
      m = x;
      app.requestUpdate();
    },
    (e: unknown) => {
      problem = sentence(e);
      app.requestUpdate();
    }
  );
  /**
   * Show a row with a label and an amount.
   *
   * @param k - The label.
   * @param n - The amount.
   * @param cls - A CSS class for the amount, for example "over".
   * @returns The row.
   */
  const kv = (k: string, n: number, cls = '') =>
    html`<div class="kv"><span>${k}</span><span class="amt ${cls}">${money(n, h)}</span></div>`;
  app.openSheet(
    () => html`<h2 class="title small">${h.name}, ${monthWord(name)}</h2>
    ${
      !m
        ? html`${problem ? html`<p class="help bad" role="alert">${problem}</p>` : nothing}`
        : html`<div class="group">
      ${m.carried ? kv('Carried in', m.carried) : nothing}
      ${kv(m.head.kind === 'home' ? 'Your share' : 'Given', m.given)}
      ${m.movedIn ? kv('Moved in', m.movedIn) : nothing}${m.movedOut ? kv('Moved out', -m.movedOut) : nothing}
      ${kv('Spent', m.spent)}${m.refunded ? kv('Refunded', m.refunded) : nothing}${m.handed ? kv('Handed to the household', m.handed) : nothing}
      ${kv(m.left < 0 ? 'Owes' : 'Left', Math.abs(m.left), m.left < 0 ? 'over' : '')}</div>
      ${m.paused ? html`<p class="help">Paused: it got nothing this month.</p>` : nothing}
      ${m.entries.length ? html`<div class="list">${m.entries.map(e => headEntryRow(app, h, e))}</div>` : html`<p class="help">Nothing spent from it this month.</p>`}`
    }
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button>
      <button class="link" @click=${() => {
        app.closeSheet();
        app.go(`/?head=${h.id}&month=${name}`);
      }}>Open in the Log</button></div>`
  );
}

// --- Over and under (4a). Round 2: 3a. PR 1: 1a–4a. --------------------------

/**
 * Show "Over and under".
 *
 * For monthly heads, the screen shows the amount that they got less the
 * amount that they spent, by month or by year. When the view is not in the
 * main currency, it also shows long-term heads against their plan.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function overUnder(app: App): TemplateResult {
  const a = load(app);
  if (!a) return html`${back}${error(app.error)}`;
  const c = curOf(a);
  const heads = rowsIn(a, c);
  const t = totals(heads.map(asRow), a.months.length, c.main);
  const byYear = params().get('by') === 'year';
  const span = byYear
    ? yearsOf(a.months).map(y => {
        const idx = a.months.flatMap((m, i) => (m.startsWith(y) ? [i] : []));
        /**
         * Add one total for all the months of the year.
         *
         * @param k - The name of the total.
         * @returns The sum.
         */
        const sum = (k: keyof Totals) => idx.reduce((s, i) => s + t[i][k], 0);
        return {
          label: y,
          got: sum('monthlyGot'),
          spent: sum('monthlySpent'),
          under: sum('under'),
        };
      })
    : a.months.map((m, i) => ({
        label: monthOf(m),
        got: t[i].monthlyGot,
        spent: t[i].monthlySpent,
        under: t[i].under,
      }));
  const all = span.reduce(
    (s, x) => ({
      got: s.got + x.got,
      spent: s.spent + x.spent,
      under: s.under + x.under,
    }),
    {got: 0, spent: 0, under: 0}
  );
  const long = heads.filter(h => !isMonthly(h.kind) && !c.main);
  return html`${back}<h1 class="title">Over and under</h1><p class="lede">${rangeWords(a)}. Monthly heads: what they got less what they spent</p>
    ${controls(app, a, c)}
    <div class="seg" role="radiogroup" aria-label="By"><label><input type="radio" name="by" .checked=${!byYear} @change=${() => setParam(app, 'by', null)}><span>By month</span></label>
      <label><input type="radio" name="by" .checked=${byYear} @change=${() => setParam(app, 'by', 'year')}><span>By year</span></label></div>
    ${viewBar(app, {
      name: 'Over and under',
      csv: (): Numbers => ({
        columns: [
          byYear ? 'Year' : 'Month',
          'Got',
          'Spent',
          'Under (over, less than 0)',
          'Currency',
        ],
        rows: [...span, {label: 'All', ...all}].map(x => [
          x.label,
          dec(x.got, c),
          dec(x.spent, c),
          dec(x.under, c),
          c.code,
        ]),
      }),
    })}
    ${empty(a)}
    <div class="numbers wide" tabindex="0" role="region" aria-label="Over and under"><table>
      <thead><tr><th scope="col">${byYear ? 'Year' : 'Month'}</th><th scope="col">Got</th><th scope="col">Spent</th><th scope="col">Over or under</th></tr></thead>
      <tbody>${span.map(x => html`<tr><th scope="row">${x.label}</th><td>${money(x.got, c)}</td><td>${money(x.spent, c)}</td><td>${overWords(x.under, c)}</td></tr>`)}</tbody>
      <tfoot><tr><th scope="row">All</th><td>${money(all.got, c)}</td><td>${money(all.spent, c)}</td><td>${overWords(all.under, c)}</td></tr></tfoot></table></div>
    ${
      long.length
        ? html`<p class="sub-h">Long-term heads, saved against their plan</p>
      <div class="numbers wide" tabindex="0" role="region" aria-label="Long-term heads"><table>
        <thead><tr><th scope="col">Budget head</th><th scope="col">Got</th><th scope="col">Spent</th><th scope="col">Holds at the end</th><th scope="col">Against plan</th></tr></thead>
        <tbody>${long.map(h => {
          const x = longTerm(h.cells);
          const plan = x.waiting
            ? 'Waiting for an answer'
            : x.behind
              ? html`<span class="amt over">behind by ${money(x.behind, h)}</span>`
              : 'On plan';
          return html`<tr><th scope="row">${h.name}</th><td>${money(x.got, h)}</td><td>${money(x.spent, h)}</td><td>${x.left === null ? '' : money(x.left, h)}</td><td>${plan}</td></tr>`;
        })}</tbody></table></div>`
        : nothing
    }
    ${missingNote(t, c)}${error(app.error)}`;
}

// --- Trends (5a) -------------------------------------------------------------

type Line = {spent: Array<number | null>; got: Array<number | null>};
/**
 * Calculate the lines of a chart for some budget heads.
 *
 * @param rows - The budget heads.
 * @param months - The number of months.
 * @param c - The currency of the view.
 * @returns The spent and got amounts of each month. A month is null if no
 * budget head has data for it.
 */
function lineOf(rows: AHead[], months: number, c: Cur): Line {
  const t = totals(rows.map(asRow), months, c.main);
  /**
   * Find if a budget head has data for a month.
   *
   * @param i - The index of the month.
   * @returns `true` if one or more budget heads have data for the month.
   */
  const has = (i: number) => rows.some(h => h.cells[i]);
  return {
    spent: t.map((x, i) => (has(i) ? x.spent : null)),
    got: t.map((x, i) => (has(i) ? x.got : null)),
  };
}

/**
 * Find a round value for the top of the axis of a chart.
 *
 * The value is 3 times 1, 2, 2.5, 5 or 10, times a power of 10. Thus each of
 * the 3 lines of the grid has a round value.
 *
 * @param max - The largest value on the chart.
 * @returns The top of the axis.
 */
function niceTop(max: number): number {
  const raw = Math.max(max, 1) / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return 3 * pow * ([1, 2, 2.5, 5, 10].find(m => m * pow >= raw) ?? 10);
}

/**
 * Make a chart of the spent and got amounts of each month.
 *
 * The chart shows "spent" as a solid line in the text color of the accent. It
 * shows "got" as a dashed line in its partner color. The loan chart uses the
 * same lines (design.md, Charts).
 *
 * @param app - The app.
 * @param months - The months, as "YYYY-MM".
 * @param l - The lines.
 * @param c - The currency of the view.
 * @param name - The name of the chart, for its label.
 * @param small - `true` for a small chart in a card, with no axis and no tip.
 * @param max - The largest value for the scale, if it is not the largest
 * value of the lines. A group of charts uses it to have one scale.
 * @returns The chart.
 */
function chart(
  app: App,
  months: string[],
  l: Line,
  c: Cur,
  name: string,
  small = false,
  max?: number
): TemplateResult {
  const v = state(app);
  const [W, H, X0] = small
    ? [160, 64, 4]
    : matchMedia('(max-width: 600px)').matches
      ? [340, 200, 70]
      : [600, 220, 84];
  const [X1, Y0, Y1] = small ? [W - 4, 4, H - 4] : [W - 10, 12, H - 28];
  const top = niceTop(
    max ?? Math.max(...l.spent.map(n => n ?? 0), ...l.got.map(n => n ?? 0))
  );
  /**
   * Find the x position of a month.
   *
   * @param i - The index of the month.
   * @returns The x position.
   */
  const x = (i: number) =>
    X0 + ((X1 - X0) * i) / Math.max(months.length - 1, 1);
  /**
   * Find the y position of an amount.
   *
   * An amount less than 0 or more than the top stays at the edge of the chart.
   *
   * @param n - The amount.
   * @returns The y position.
   */
  const y = (n: number) =>
    Y0 + (Y1 - Y0) * (1 - Math.max(0, Math.min(n, top)) / top);
  /**
   * Make the SVG path for a line. A null value makes a gap in the line.
   *
   * @param pts - The amount of each month, or null.
   * @returns The data of the path.
   */
  const path = (pts: Array<number | null>) =>
    pts
      .map((n, i) =>
        n === null
          ? ''
          : `${pts[i - 1] == null ? 'M' : 'L'}${x(i).toFixed(1)} ${y(n).toFixed(1)}`
      )
      .join(' ');
  /**
   * Format an amount for the chart, with no ".00" at the end.
   *
   * @param n - The amount.
   * @returns The amount as text.
   */
  const label = (n: number) => money(n, c).replace(/\.0+$/, '');
  const lastAt = l.spent.findLastIndex(n => n !== null);
  if (small) {
    return html`<svg class="burn" viewBox="0 0 ${W} ${H}" role="img" aria-label="${name}: spent each month against what it got"><path class="plan" d=${path(l.got)}/><path class="actual" d=${path(l.spent)}/>
      ${lastAt >= 0 ? svg`<circle class="now" cx=${x(lastAt).toFixed(1)} cy=${y(l.spent[lastAt]!).toFixed(1)} r="3"/>` : nothing}</svg>`;
  }
  const hover = typeof v.hover === 'number' ? v.hover : null;
  /**
   * Show the tip for the month that is nearest to the pointer.
   *
   * @param e - The pointer event.
   * @throws Malformed if the chart is not an SVG element.
   */
  const move = (e: PointerEvent) => {
    const box = readers
      .elementOf(e.currentTarget, SVGElement)
      .getBoundingClientRect();
    const at = Math.round(
      (((e.clientX - box.left) / box.width) * W - X0) /
        ((X1 - X0) / Math.max(months.length - 1, 1))
    );
    const i = Math.max(0, Math.min(months.length - 1, at));
    if (v.hover !== i) {
      v.hover = i;
      app.requestUpdate();
    }
  };
  /**
   * Move the tip from month to month with the arrow keys, Home and End.
   *
   * @param e - The keyboard event.
   */
  const key = (e: KeyboardEvent) => {
    const step = {
      ArrowRight: 1,
      ArrowLeft: -1,
      Home: -months.length,
      End: months.length,
    }[e.key];
    if (!step) return;
    e.preventDefault();
    v.hover = Math.max(
      0,
      Math.min(months.length - 1, (hover ?? lastAt) + step)
    );
    app.requestUpdate();
  };
  /**
   * Make the tip for a month: the spent and got amounts of the month.
   *
   * @param i - The index of the month.
   * @returns The tip.
   */
  const tip = (i: number) => {
    const tx = x(i) < W / 2 ? x(i) + 10 : x(i) - 182;
    return svg`<g class="tip" transform="translate(${tx.toFixed(1)} ${Y0 + 4})"><rect width="172" height="58" rx="10"/>
      <text x="10" y="17" class="tip-h">${monthOf(months[i])}</text>
      <text x="10" y="35">Spent</text><text x="162" y="35" text-anchor="end" class="tip-n">${l.spent[i] === null ? '–' : label(l.spent[i])}</text>
      <text x="10" y="51">Got</text><text x="162" y="51" text-anchor="end" class="tip-n">${l.got[i] === null ? '–' : label(l.got[i])}</text></g>`;
  };
  return html`<div class="chart"><div class="legend"><span><i class="k-act"></i>Spent</span><span><i class="k-plan"></i>Got</span></div>
    <svg class="burn" viewBox="0 0 ${W} ${H}" role="img" tabindex="0" aria-label="${name}: spent each month against what it got. Arrow keys step through the months."
      @pointermove=${move} @pointerleave=${() => {
        v.hover = null;
        app.requestUpdate();
      }} @keydown=${key} @blur=${() => {
        v.hover = null;
        app.requestUpdate();
      }}>
      <g class="grid">${[0, 1, 2, 3].map(i => svg`<path d="M${X0} ${y((top * i) / 3).toFixed(1)}H${X1}"/>`)}</g>
      <g class="axis">${[0, 1, 2, 3].map(i => svg`<text x=${X0 - 6} y=${(y((top * i) / 3) + 4).toFixed(1)} text-anchor="end">${label((top * i) / 3)}</text>`)}
        <text x=${X0} y=${H - 8} text-anchor="start">${monthOf(months[0])}</text><text x=${X1} y=${H - 8} text-anchor="end">${monthOf(months.at(-1)!)}</text></g>
      <path class="plan" d=${path(l.got)}/><path class="actual" d=${path(l.spent)}/>
      ${lastAt >= 0 ? svg`<circle class="now" cx=${x(lastAt).toFixed(1)} cy=${y(l.spent[lastAt]!).toFixed(1)} r="4.5"/>` : nothing}
      ${hover !== null ? svg`<path class="cross" d="M${x(hover).toFixed(1)} ${Y0}V${Y1}"/>${tip(hover)}` : nothing}</svg>
    <button class="link" aria-expanded=${v.numbers ? 'true' : 'false'} @click=${() => {
      v.numbers = !v.numbers;
      app.requestUpdate();
    }}>${v.numbers ? 'Hide the numbers' : 'Show the numbers'}</button>
    ${
      v.numbers
        ? html`<div class="numbers wide" tabindex="0" role="region" aria-label="${name}, month by month"><table><thead><tr><th scope="col">Month</th><th scope="col">Spent</th><th scope="col">Got</th></tr></thead>
      <tbody>${months.map((m, i) => html`<tr><th scope="row">${monthOf(m)}</th><td>${l.spent[i] === null ? '' : money(l.spent[i], c)}</td><td>${l.got[i] === null ? '' : money(l.got[i], c)}</td></tr>`)}</tbody></table></div>`
        : nothing
    }</div>`;
}

/**
 * Add the amounts of a line. A null value counts as 0.
 *
 * @param xs - The amounts.
 * @returns The sum.
 */
const sumOf = (xs: Array<number | null>) =>
  xs.reduce<number>((s, n) => s + (n ?? 0), 0);
/**
 * Write the difference between "got" and "spent" for a line.
 *
 * @param l - The line.
 * @param c - The currency of the view.
 * @returns "over" or "under", with the amount.
 */
const against = (l: Line, c: Cur) => {
  const d = sumOf(l.got) - sumOf(l.spent);
  return d < 0 ? `over ${money(-d, c)}` : `under ${money(d, c)}`;
};

/**
 * Show the Trends screen (5a).
 *
 * The screen shows small charts side by side, one group at a time. All the
 * charts of a group use one scale. Each chart is a link to the screen
 * of that chart.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function trends(app: App): TemplateResult {
  const a = load(app);
  if (!a) return html`${back}${error(app.error)}`;
  const c = curOf(a);
  const heads = rowsIn(a, c);
  const groups = a.groups.filter(g =>
    g.heads.some(id => heads.some(h => h.id === id))
  );
  const g = groups.find(x => x.id === params().get('group')) ?? groups[0];
  const inG = g ? heads.filter(h => g.heads.includes(h.id)) : [];
  const lines = inG.map(h => ({h, l: lineOf([h], a.months.length, c)}));
  const whole = lineOf(inG, a.months.length, c);
  const max = Math.max(
    1,
    ...[whole, ...lines.map(x => x.l)]
      .flatMap(l => [...l.spent, ...l.got])
      .map(n => n ?? 0)
  );
  /**
   * Show a small chart, as a link to the screen of the chart.
   *
   * @param href - The address of the screen of the chart.
   * @param name - The name of the chart.
   * @param l - The line.
   * @returns The card.
   */
  const card = (href: string, name: string, l: Line) =>
    html`<a class="chart small-c" href="${href}${location.search}"><p class="chart-t">${name}<span>${against(l, c)}</span></p>${chart(app, a.months, l, c, name, true, max)}</a>`;
  return html`${back}<h1 class="title">Trends</h1><p class="lede">${rangeWords(a)}</p>${controls(app, a, c)}
    ${
      groups.length > 1
        ? html`<div class="chips" role="radiogroup" aria-label="Group">${groups.map(
            x => html`<label><input type="radio" name="grp" .checked=${x.id === g?.id}
      @change=${() => setParam(app, 'group', x.id)}><span>${x.name}</span></label>`
          )}</div>`
        : nothing
    }
    ${viewBar(app, {
      name: g ? `Trends, ${g.name}` : 'Trends',
      csv: (): Numbers => {
        const all = [
          {name: g ? `All of ${g.name}` : 'All', l: whole, c},
          ...lines.map(({h, l}) => ({
            name: h.name,
            l,
            c: c.main ? c : h,
          })),
        ];
        return {
          columns: [
            'Month',
            ...all.flatMap(x => [`${x.name}, spent`, `${x.name}, got`]),
          ],
          rows: a.months.map((m, i) => [
            m,
            ...all.flatMap(x => [dec(x.l.spent[i], x.c), dec(x.l.got[i], x.c)]),
          ]),
        };
      },
    })}${empty(a)}
    ${
      g
        ? html`<div class="smalls">${card(`/analytics/trends/${g.id}`, `All of ${g.name}`, whole)}
      ${lines.map(({h, l}) => card(`/analytics/trends/${h.id}`, h.name, l))}</div>`
        : nothing
    }${error(app.error)}`;
}

/**
 * Show the chart of one budget head or one group.
 *
 * The id of the budget head or the group is in the path.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function trend(app: App): TemplateResult {
  const a = load(app);
  const id = app.path.split('/')[3];
  const backT = html`<a class="back" href="/analytics/trends${location.search}"><ib-icon name="back"></ib-icon>Trends</a>`;
  if (!a) return html`${backT}${error(app.error)}`;
  const c0 = curOf(a);
  const g = a.groups.find(x => x.id === id);
  const h = a.heads.find(x => x.id === id);
  const c: Cur =
    h && !c0.main ? {code: h.currency, minor: h.minor, main: false} : c0;
  const rows = h
    ? [h]
    : g
      ? rowsIn(a, c).filter(x => g.heads.includes(x.id))
      : [];
  const name = h?.name ?? (g ? `All of ${g.name}` : '');
  if (!rows.length)
    return html`${backT}<h1 class="title">Nothing here</h1><p class="lede">That budget head or group has no months in this range.</p>`;
  const l = lineOf(rows, a.months.length, c);
  return html`${backT}<h1 class="title">${name}</h1>
    <p class="lede">${rangeWords(a)}. Spent ${money(sumOf(l.spent), c)} of ${money(sumOf(l.got), c)} got</p>
    ${controls(app, a, c)}${viewBar(app, {
      name,
      csv: (): Numbers => ({
        columns: ['Month', 'Spent', 'Got', 'Currency'],
        rows: a.months.map((m, i) => [
          m,
          dec(l.spent[i], c),
          dec(l.got[i], c),
          c.code,
        ]),
      }),
      svg: () => svgOf(document.querySelector<SVGSVGElement>('main svg.burn')),
    })}${chart(app, a.months, l, c, name)}${error(app.error)}`;
}
