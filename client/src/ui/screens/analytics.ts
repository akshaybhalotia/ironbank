// Analytics (step 6, part 1): the wide view, over and under, and trends, for a range of budget months, by currency or
// in the main one (round 1: 2a–7a, 17a; round 2: 1a–3a, 7a; PR 1: 1a–8a). Worked out on the device; nothing is stored.
import {html, nothing, svg, type TemplateResult} from 'lit';
import {may} from './entries.ts';
import type {App} from '../app.ts';
import type {Result} from '../../ironbank.ts';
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

/** What the engine's analytics call answers, for a range of months. */
type Data = Result<'analytics'>;
/** A budget head's months, as analytics gives them. */
type AHead = Data['heads'][number];
/** A head's month, as its sheet shows it. */
type HeadMonth = Result<'headMonth'>;
/** A range of months: a preset's key, and its first and last month. */
type Range = {range: string; from: string; to: string};

/** What the analytics screens keep while their path is open: the data, and where the charts and tables are. */
type State = {
  key?: string;
  data?: Data;
  scrolledTo?: string;
  at?: number;
  hover?: number | null;
  numbers?: boolean;
};
const state = screenState<State>(() => ({}));

const gc = (g?: Readonly<Record<string, unknown>>) =>
  `g-${readers.opt(readers.str)(g?.colour, 'colour') ?? 'neutral'}`;
const short = (ym: string) =>
  new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 1).toLocaleDateString(
    'en-GB',
    {month: 'short'}
  );
const params = () => new URLSearchParams(location.search);
export const rangeWords = (a: {from: string; to: string}) =>
  a.from === a.to ? monthOf(a.from) : `${monthOf(a.from)} to ${monthOf(a.to)}`;

// The range and the currency switch, kept in the address so Back and a link keep them.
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

// Which currency a view shows: one of the heads' own, or the main one with everything added up (7a).
type Cur = {code: string; minor: number; main: boolean};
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
const rowsIn = (a: Data, c: Cur): AHead[] =>
  a.heads.filter(h => c.main || h.currency === c.code);
const money = (n: number, c: Cur | {currency: string; minor: number}) =>
  formatAmount(n, 'code' in c ? c.code : c.currency, c.minor);
const dec = (n: number | null, c: {minor: number}) =>
  n === null ? null : decimal(n, c.minor);

// A chart as a picture (11a): its colours written in, since the page's styles don't go with it.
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
const overWords = (n: number, c: Cur) =>
  n < 0
    ? html`<span class="amt over">${money(-n, c)} over</span>`
    : html`<span class="amt">${money(n, c)} under</span>`;

// The range's presets, or months picked (round 2, 7a): the same for every view and a pivot.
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
      ${a.main ? html`<label><input type="radio" name="cur" .checked=${c.main} @change=${() => setParam(app, 'in', 'main')}><span>In ${currencySymbol(a.main)}, added up</span></label>` : nothing}</div>`
        : nothing
    }`;
}

function rangeSheet(app: App, a: Range): void {
  const v = {from: a.from, to: a.to, problem: ''};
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
      v.from = readers.elementOf(e.target, HTMLInputElement).value;
    }}></label>
      <label class="field"><span>To</span><input type="month" .value=${v.to} @input=${(
        e: Event
      ) => {
        v.to = readers.elementOf(e.target, HTMLInputElement).value;
      }}></label></div>
    ${v.problem ? html`<p class="help bad" role="alert">${v.problem}</p>` : nothing}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" @click=${save}>Show them</button></div>`
  );
}

// "Left out" (7a): how many entries had no main-currency amount, and heads none at all.
function missingNote(t: Totals[], c: Cur): TemplateResult | typeof nothing {
  const n = t.reduce((s, x) => s + x.missing, 0);
  return c.main && n
    ? html`<p class="help">${n === 1 ? '1 entry or budget head has' : `${n} entries or budget heads have`} no ${currencySymbol(c.code)} amount, so ${n === 1 ? "it's" : "they're"} left out.</p>`
    : nothing;
}
const asRow = (h: AHead): Row => ({kind: h.kind, cells: h.cells, main: h.main});

// --- the list --------------------------------------------------------------------------------------------------

/**
 * A link in the Analytics list.
 *
 * @param href - Where it goes.
 * @param what - Its name.
 * @param meta - Its second line.
 * @returns The link.
 */
const item = (href: string, what: string, meta: string) =>
  html`<a class="kv member" href=${href}><span>${what}<span class="meta">${meta}</span></span><ib-icon name="back" class="flip"></ib-icon></a>`;

export function analytics(app: App): TemplateResult {
  return html`<h1 class="title">Analytics</h1><p class="lede">Worked out on this device from what you can see</p>
    <div class="group">${item('/analytics/wide', 'Wide view', 'Every budget head, month by month')}
      ${item('/analytics/over', 'Over and under', 'Monthly heads, month by month and by year')}
      ${item('/analytics/trends', 'Trends', "Each head's spends against what it got")}
      ${item('/analytics/pivot', 'Pivot', 'Pick the rows, the columns and the figure')}
      ${item('/analytics/tags', 'Tags', "Every tag, and what's under it")}
      ${app.hasConsole && may(app, 'console') ? item('/analytics/sql', 'SQL console', 'Ask your own questions, in SQL') : nothing}</div>
    ${viewList(app, item)}`;
}

const back = html`<a class="back" href="/analytics"><ib-icon name="back"></ib-icon>Analytics</a>`;
const empty = (a: Data) =>
  !a.heads.length
    ? html`<p class="help">No budget head has a month in ${rangeWords(a)}.</p>`
    : nothing;

// --- the wide view (3b, 17a) -----------------------------------------------------------------------------------

type Fig = 'spent' | 'got' | 'left';
const FIGS: Fig[] = ['spent', 'got', 'left'];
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
 * A head's name in the wide view, with the month it closed or stopped.
 *
 * @param h - The head.
 * @returns Its label.
 */
const headLabel = (h: AHead) =>
  html`${h.name}${h.closed ? html`<span class="meta">${h.closed.how === 'close' ? 'Closed' : 'Stopped'} in ${monthWord(h.closed.name)}</span>` : nothing}`;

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
  const show = (h: AHead, i: number) => {
    const x = cellValue(h, i, fig, c);
    if (x === null) return '';
    if (h.cells[i]?.paused && fig === 'got') return 'Paused';
    return x === 'missing' ? 'No amount' : money(x, c.main ? c : h);
  };
  const label = headLabel;
  const any = (i: number) => heads.some(h => h.cells[i]);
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
  // A phone: one month at a time (3b), the last one first.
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
  return html`${back}<h1 class="title">Wide view</h1><p class="lede">${rangeWords(a)}, in ${c.main ? `${currencySymbol(c.code)}, added up` : c.code}</p>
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

// The wide table opens on the latest months, scrolled to its right end, once per load.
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

// A head's month (17a): what it got, spent and has left, and its entries; "Open in the Log" filters the Log to them.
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
      ${kv('Spent', m.spent)}${m.refunded ? kv('Refunded', m.refunded) : nothing}${m.handed ? kv('Handed over', m.handed) : nothing}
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

// --- over and under (4a; round 2: 3a; PR 1: 1a–4a) -----------------------------------------------------------------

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

// --- trends (5a) ---------------------------------------------------------------------------------------------------

type Line = {spent: Array<number | null>; got: Array<number | null>};
function lineOf(rows: AHead[], months: number, c: Cur): Line {
  const t = totals(rows.map(asRow), months, c.main);
  const has = (i: number) => rows.some(h => h.cells[i]);
  return {
    spent: t.map((x, i) => (has(i) ? x.spent : null)),
    got: t.map((x, i) => (has(i) ? x.got : null)),
  };
}

function niceTop(max: number): number {
  const raw = Math.max(max, 1) / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return 3 * pow * ([1, 2, 2.5, 5, 10].find(m => m * pow >= raw) ?? 10);
}

// Spent solid in the accent's text colour, got dashed in its partner, as the loan chart draws them (design.md, Charts).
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
  const x = (i: number) =>
    X0 + ((X1 - X0) * i) / Math.max(months.length - 1, 1);
  const y = (n: number) =>
    Y0 + (Y1 - Y0) * (1 - Math.max(0, Math.min(n, top)) / top);
  const path = (pts: Array<number | null>) =>
    pts
      .map((n, i) =>
        n === null
          ? ''
          : `${pts[i - 1] == null ? 'M' : 'L'}${x(i).toFixed(1)} ${y(n).toFixed(1)}`
      )
      .join(' ');
  const label = (n: number) => money(n, c).replace(/\.0+$/, '');
  const lastAt = l.spent.findLastIndex(n => n !== null);
  if (small) {
    return html`<svg class="burn" viewBox="0 0 ${W} ${H}" role="img" aria-label="${name}: spent each month against what it got"><path class="plan" d=${path(l.got)}/><path class="actual" d=${path(l.spent)}/>
      ${lastAt >= 0 ? svg`<circle class="now" cx=${x(lastAt).toFixed(1)} cy=${y(l.spent[lastAt]!).toFixed(1)} r="3"/>` : nothing}</svg>`;
  }
  const hover = typeof v.hover === 'number' ? v.hover : null;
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

const sumOf = (xs: Array<number | null>) =>
  xs.reduce<number>((s, n) => s + (n ?? 0), 0);
const against = (l: Line, c: Cur) => {
  const d = sumOf(l.got) - sumOf(l.spent);
  return d < 0 ? `over ${money(-d, c)}` : `under ${money(d, c)}`;
};

// Small ones side by side, a group at a time, on one scale per group (5a); each opens its own.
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
