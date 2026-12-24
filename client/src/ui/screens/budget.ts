// Budget (build.md, Step 3): budget heads in groups, each head's page, and the forms for heads, groups, the day the
// month starts, Home's ratio, spends, refunds and moves. Spends and refunds work offline; the rest needs a connection.
import {html, nothing, type TemplateResult} from 'lit';
import {styleMap} from 'lit/directives/style-map.js';
import type {App} from '../app.ts';
import type {Result} from '../../ironbank.ts';
import type {Sticker} from '../../stickers.ts';
import type * as wire from '../../wire.ts';
import {
  byLine,
  type ByWhom,
  call,
  changedFields,
  deviceWord,
  error,
  loadOnce,
  offline,
  screenState,
  sentence,
} from '../util.ts';
import {loadStickers, sticker} from '../stickers.ts';
import {
  copyTitle,
  daysWord,
  headLede,
  headLine,
  inMain,
  isLongTerm,
  isoDay,
  monthOf,
  monthWord,
  perMonth,
  spentEarly,
  localDay,
  wsName,
} from '../words.ts';
import {
  addMonths,
  flowMonth,
  monthEnd,
  monthName,
  monthStart,
  targetNow,
  type Month,
} from '../../months.ts';
import {GROUPS} from '../colours.ts';
import {
  currencyName,
  currencySymbol,
  formatAmount,
  minorUnits,
  parseAmount,
  typedAmount,
} from '../../money.ts';
import {
  HOME_KIND,
  LOAN_TYPES,
  NAME_MAX,
  NOTE_MAX,
  SHARES,
  needsMain,
  needsSecond,
  owes,
} from '../../content.ts';
import {split} from '../../home.ts';
import {addLabel, addList, entrySheet, may, mayAdd, meHex} from './entries.ts';
import {emiSheet} from './emis.ts';
import {signedInAs} from './unlock.ts';
import {mainCurrencySheet, pickCurrency, startAdding} from './books.ts';
import {headlessSheet} from './imports.ts';
import {historyLink} from './history.ts';
import {newRepeat, repeatRows, saveRepeating} from './repeat.ts';
import {planNext, planWords} from './drafts.ts';
import {moreSheet} from './monthday.ts';
import {tagField, tagsToSave, usedTags} from '../tags.ts';
import * as readers from '../../check.ts';

/** A currency and its minor units: what an amount is shown in. */
type Unit = {currency: string; minor: number};
/** What the engine's budget call answers. */
type BudgetData = Result<'budget'>;
/** A budget head, with the sticker Budget shows by its name. */
export type Head = BudgetData['heads'][number] & {
  sticker?: Sticker | null;
};
/** A group of budget heads. */
type Group = BudgetData['groups'][number] & {heads: Head[]};
/** The budget, as the Budget screens show it. */
export type Budget = Omit<BudgetData, 'heads' | 'groups'> & {
  heads: Head[];
  groups: Group[];
};
/** An entry on a budget head's page. */
type HeadEntry = Result<'headEntries'>[number];
/** The stickers this workspace has earned. */
type Stickers = Awaited<ReturnType<typeof loadStickers>>;

/** What the Budget screens keep while their path is open. */
type State = {
  loaded?: number;
  budget?: Budget;
  stickers?: Stickers;
  headless?: number;
  leftoverAsked?: boolean;
  notNow?: boolean;
  entriesFor?: string;
  entries?: HeadEntry[];
};
const state = screenState<State>(() => ({}));

const optStr = readers.opt(readers.str);
const optNum = readers.opt(readers.num);

const money = (units: number, h: Unit) =>
  formatAmount(units, h.currency, h.minor);
const signed = (units: number, h: Unit) =>
  `${units < 0 ? '−' : ''}${money(Math.abs(units), h)}`;
const NOT_GIVEN = 'Not yet given to a budget head';
export const ordinal = (n: number) =>
  `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
const gc = (g?: Readonly<Record<string, unknown>>) =>
  `g-${optStr(g?.colour, 'colour') ?? 'neutral'}`; // sets --g and --g-bg (tokens.css)
const household = (app: App) => app.workspace?.kind === 'household';
const whose = (app: App) =>
  household(app) ? `${wsName(app.workspace)}'s` : 'your';

async function load(app: App): Promise<void> {
  try {
    const [data, headless] = await Promise.all([
      call('budget', app.current, localDay()),
      call('headless', app.current),
    ]);
    const shown: Budget = data;
    const stickers = await loadStickers(app);
    for (const h of [...shown.heads, ...shown.groups.flatMap(g => g.heads)])
      h.sticker = stickers.heads[h.id];
    Object.assign(state(app), {
      budget: shown,
      stickers,
      headless: headless.rows.length,
    });
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

function budgetOf(app: App): Budget | undefined {
  loadOnce(state(app), app, () => void load(app));
  return state(app).budget;
}

/**
 * The budget the Budget screen has loaded, without loading it.
 *
 * @param app - The app.
 * @returns The budget, or undefined before it loads.
 */
export function shownBudget(app: App): Budget | undefined {
  return state(app).budget;
}

const fabFor = (app: App) =>
  mayAdd(app)
    ? html`<button class="pill fab" @click=${() => addList(app, () => startAdding(app))}><ib-icon name="plus"></ib-icon>${addLabel(app)}</button>`
    : nothing;
// The same, beside the title on a laptop, as on Books and the Log.
const addFor = (app: App) =>
  mayAdd(app)
    ? html`<button class="pill add" @click=${() => addList(app, () => startAdding(app))}><ib-icon name="plus"></ib-icon>${addLabel(app)} <kbd>N</kbd></button>`
    : nothing;

export function budget(app: App): TemplateResult {
  const b = budgetOf(app);
  if (!b) return html`${error(app.error)}`;
  const earner = may(app, 'head');
  if (!b.groups.length) {
    const home = household(app)
      ? `${wsName(app.workspace)}'s money`
      : 'your money';
    return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">No budget heads yet</h1>
      ${
        earner
          ? html`<p>Budget heads are what ${home} is for: rent, groceries, a holiday. Add one, and its group with it.</p>
        <p><button class="pill" @click=${() => startHead(app)}>Add a budget head</button></p>`
          : html`<p>Budget heads are what ${home} is for. An earner adds them.</p>`
      }${error(app.error)}</div>`;
  }
  const m = b.heads.length ? b.month : null; // "Budget" until the first head
  // What's left this month, per currency, over monthly heads only; other heads show what's saved.
  const line = new Map<string, {left: number; of: number; h: Head}>();
  for (const h of b.heads) {
    if (h.kind !== 'monthly' || h.stopped) continue;
    const x = line.get(h.currency) ?? {left: 0, of: 0, h};
    [x.left, x.of] = [
      x.left + h.balance,
      x.of + readers.num(h.amount, 'amount'),
    ];
    line.set(h.currency, x);
  }
  const sums = [...line.values()];
  const v = state(app);
  const income = b.income;
  // A month's leftover is asked each time Budget opens, until it's answered; Later closes it until then (build.md, Income).
  if (m && earner && income?.waiting.length && !v.leftoverAsked && !app.sheet) {
    // Home's too (13c)
    v.leftoverAsked = true;
    queueMicrotask(() => void leftoverSheet(app, income));
  }
  return html`<div class="head-row"><div><h1 class="title">${m ? html`${monthWord(m.name)}<span class="lap"> budget</span>` : 'Budget'}${m && v.stickers?.fresh ? sticker('fresh_page', `budget-${app.current}`) : nothing}</h1>
      ${
        m
          ? sums.length
            ? sums.map(
                (x, i) =>
                  html`<p class="sum-line"><span class="amt">${signed(x.left, x.h)}</span> <span class="dim">left of</span> <span class="amt">${money(x.of, x.h)}</span><span class="dim">${i ? html`<span class="lap"> this month.</span>` : html`<span class="lap"> this month</span>. Day ${m.n} of ${m.of}`}</span></p>`
              )
            : html`<p class="sum-line dim">Day ${m.n} of ${m.of}</p>`
          : nothing
      }</div>${addFor(app)}</div>
    ${
      m
        ? html`<p class="row-l">${may(app, 'draft') ? html`<button class="pill quiet" @click=${() => planNext(app, b)}>Plan ${monthWord(m.next)}<kbd class="lap">P</kbd></button>` : nothing}
      <button class="pill quiet" @click=${() => moreSheet(app, b, () => void load(app))}>More</button></p>`
        : nothing
    }
    ${b.planned.map(x => html`<div class="notice info"><i></i><p>From ${monthWord(x.name)}: ${x.reason}, ${x.changes} ${x.changes === 1 ? 'change' : 'changes'}.</p></div>`)}
    ${
      v.headless && may(app, 'spend', 'update')
        ? html`<div class="notice info"><i></i><p>${v.headless} imported ${v.headless === 1 ? 'spend needs' : 'spends need'} a budget head.</p>
      <button class="link" @click=${() => void headlessSheet(app).then(() => load(app))}>Give them heads</button></div>`
        : nothing
    }
    ${household(app) && b.home?.ask && !earner ? html`<div class="panel sum"><p>Waiting for a new ratio. An earner sets how ${wsName(app.workspace)}'s budget heads are shared from ${monthWord(monthName(b.home.ask.from, b.monthDay ?? 1))}.</p></div>` : nothing}
    ${m && !household(app) ? incomeCheck(app, b, earner) : nothing}
    ${m && household(app) && b.home ? homeCheck(app, b, b.home.month) : nothing}
    ${m && earner ? toMoveList(app, b) : nothing}
    ${earner ? html`<p class="row-l"><button class="pill quiet" @click=${() => startHead(app)}>Add a budget head</button></p>` : nothing}
    ${b.groups.map(
      g => html`<section class="grp ${gc(g)}"><h2>${g.name}${earner && !isHomeGroup(g) ? html`<button class="link" @click=${() => groupSheet(app, g)}>Edit</button>` : nothing}</h2>
      ${isHomeGroup(g) && b.monthDay === null ? dayFirst(app) : g.heads.filter(h => !h.stopped).map(h => headRow(h, m?.next ?? ''))}</section>`
    )}
    ${
      b.heads.some(h => h.stopped)
        ? html`<p class="sub-h">Stopped</p><div class="list">${b.heads
            .filter(h => h.stopped)
            .map(
              h => html`<a class="item" href="/budget/${h.id}">
      <span><span class="what">${h.name}</span><span class="meta">${h.stop ? stoppedWords(h, h.stop) : ''}</span></span><span></span></a>`
            )}</div>`
        : nothing
    }
    ${error(app.error)}${fabFor(app)}`;
}

// "Long-term money to move" (build.md, Long-term money; 5a, 5b): each long-term head's money this month, into the account
// that holds it. Not now hides it until Budget is next opened (33a); it stays until the month ends.
function toMoveList(app: App, b: Budget): TemplateResult | typeof nothing {
  if (!b.toMove.length || state(app).notNow) return nothing;
  return html`<p class="sub-h">Long-term money to move</p><div class="group">${b.toMove.map(
    x => html`<div class="kv to-move">
      <span>${x.name}<span class="meta"><span class="amt">${money(x.toMove, x)}</span> into ${x.intoName ?? 'an account you pick'}</span></span>
      <button class="pill quiet" @click=${() => recordTransfer(app, x, x.toMove, x.from, x.into)}>Record transfer</button></div>`
  )}</div>
    <p class="help"><button class="link" @click=${() => {
      state(app).notNow = true;
      app.requestUpdate();
    }}>Not now</button></p>`;
}

/** Where a long-term head's money is: its holding, or its row in the money to move. */
type Holding = NonNullable<Head['holding']>;
/** What Record transfer fills in from: a long-term head with its holding, or its row in the money to move. */
type ForTransfer =
  | {
      id: string;
      name: string;
      currency: string;
      minor: number;
      holding: Holding;
    }
  | BudgetData['toMove'][number];

// Transfer, filled in for a long-term head: x is the head with its holding, as budget() gives it (19a).
function recordTransfer(
  app: App,
  x: ForTransfer,
  amount: number,
  from: string | null,
  to: string | null
): void {
  const h = 'holding' in x ? x.holding : x;
  void entrySheet(app, 'transfer', undefined, undefined, false, {
    head: 'holding' in x ? x.id : x.head,
    name: x.name,
    accounts: h.accounts,
    amount,
    currency: x.currency,
    minor: x.minor,
    from,
    to,
  });
}

// Where a long-term head's money is (4a, 13b, 16b): each account and what it holds, then whether it matches what's saved.
function heldIn(app: App, h: Head): TemplateResult | typeof nothing {
  const x = h.holding;
  if (!x || (!x.rows.length && !h.balance && !x.starts.length)) return nothing;
  const held = {...h, holding: x};
  const earner = may(app, 'head');
  const rows = x.rows;
  const owed = rows.filter(r => r.n < 0);
  const most = rows.filter(r => r.n > 0).toSorted((a, b) => b.n - a.n)[0];
  const line =
    x.gap > 0
      ? html`<p class="help">${money(x.gap, h)} not moved yet.</p>`
      : x.gap < 0
        ? html`<p class="help over">${rows.filter(r => r.n > 0).length > 1 ? 'Its accounts hold' : `${most?.name ?? 'Its accounts'} holds`} ${money(-x.gap, h)} more than it's saved.</p>`
        : owed.length
          ? nothing
          : html`<p class="help">Matches what's saved.</p>`;
  const transfer =
    x.gap > 0
      ? () => recordTransfer(app, held, x.gap, x.from, x.into)
      : x.gap < 0 && most
        ? () => recordTransfer(app, held, -x.gap, most.account, null)
        : null;
  return html`<p class="sub-h">Held in</p><div class="group">
      ${rows.map(r => html`<div class="kv"><span>${r.name}${r.closed ? ' (closed)' : ''}</span><span class="amt">${money(Math.max(0, r.n), h)}</span></div>`)}
      ${rows.length ? nothing : html`<div class="kv"><span class="dim">Nowhere yet</span><span></span></div>`}
      <div class="kv"><span class="total">Held</span><span class="amt total">${money(
        rows.reduce((n, r) => n + Math.max(0, r.n), 0),
        h
      )}</span></div></div>
    ${owed.map(r => html`<p class="help">${h.name} owes ${r.name} ${money(-r.n, h)}. Each month's money for ${h.name} goes back into it until it's repaid.</p>`)}
    ${line}
    ${x.starts.map(st => html`<p class="small-note">${st.name} had ${money(st.amount, h)} for it before ironbank.${earner ? html` <button class="link" @click=${() => deleteHeldSheet(app, h, st)}>Delete</button>` : nothing}</p>`)}
    ${
      earner
        ? html`<p class="foot-links">${transfer ? html`<button class="link" @click=${transfer}>Record transfer</button>` : nothing}
      <button class="link" @click=${() => heldSheet(app, h, x)}>Add an account</button></p>`
        : nothing
    }`;
}

// Money a long-term head already had in an account (6b): never changed, only deleted and added again (12a).
function heldSheet(app: App, h: Head, holding: Holding): void {
  const taken = new Set(holding.starts.map(x => x.account));
  const open = holding.accounts.filter(a => !taken.has(a.id));
  const v = {account: open[0]?.id ?? '', amount: ''};
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const units = parseAmount(v.amount, h.minor);
      if (!units || units <= 0)
        throw new Error(
          `Type the amount as a number, like ${typedAmount(4000000, h)}`
        );
      await call('addHeld', app.current, {
        head: h.id,
        account: v.account,
        amount: units,
      });
      app.closeSheet();
    });
  };
  app.openSheet(
    () => html`<h2 class="title small">Where ${h.name}'s money is</h2>
    ${
      open.length
        ? html`<form @submit=${save} novalidate><div class="group">
        <label class="field"><span>Account</span><select @change=${(
          e: Event
        ) => {
          v.account = readers.elementOf(e.target, HTMLSelectElement).value;
        }}>
          ${open.map(a => html`<option value=${a.id} ?selected=${a.id === v.account}>${a.name}</option>`)}</select></label>
        <label class="field"><span>Holds already</span><span class="line"><input class="amt-in" inputmode="decimal" .value=${v.amount}
          @input=${(e: Event) => {
            v.amount = readers.elementOf(e.target, HTMLInputElement).value;
          }} placeholder=${money(0, h)}></span></label></div>
      <p class="help">Money that was there before you started with ironbank. To fix it later, delete it and add it again.</p>
      ${offline(app, 'This needs')}${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
        <button class="pill" ?disabled=${app.busy || !app.online}>Save</button></div></form>`
        : html`<p>Every account that can hold ${h.name}'s money already says what it had: in ${currencyName(h.currency, true)}, not a card or a loan.</p>
      <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button></div>`
    }`
  );
}

function deleteHeldSheet(
  app: App,
  h: Head,
  st: Holding['starts'][number]
): void {
  app.openSheet(
    () => html`<h2 class="title small">Delete what ${st.name} had?</h2>
    <p>${st.name} had ${money(st.amount, h)} for ${h.name} before ironbank. Deleting it takes that out of what it holds; you can add it again.</p>
    ${offline(app, 'This needs')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          await call('deleteHeld', app.current, st.id);
          app.closeSheet();
        })}>Delete</button></div>`
  );
}

// Your Home heads' group, "Households": made for you, with nothing to edit.
const isHomeGroup = (g: {heads: Array<{kind: string}>}) =>
  g.heads.length > 0 && g.heads.every(h => h.kind === HOME_KIND);

// Your Home head's months follow your books' month's day, asked first (17a), with the main currency before it if there's none.
const dayFirst = (
  app: App
) => html`<div class="panel sum"><p>Your share of each household goes into a budget head here, month by month. First, when does your month start?</p>
  <p class="row-l"><button class="pill" @click=${() => {
    const day = () =>
      monthDaySheet(app, () => {
        app.closeSheet();
        void load(app);
      });
    return app.workspace?.currency
      ? day()
      : mainCurrencySheet(app, () => day());
  }}>Set the day</button></p></div>`;

// Your Home head's figure (build.md, Your Home head): what's still to hand over, what you're ahead by, or all handed over.
// Ahead reads in plain ink, never red. Once you've left, what's left stays until you move or spend it.
function homeFigure(h: Head): {amt: string; word: string} {
  if (h.left) return {amt: money(h.balance, h), word: 'left'};
  if (h.balance > 0) return {amt: money(h.balance, h), word: 'to hand over'};
  if (h.balance < 0)
    return {amt: money(-h.balance, h), word: 'more than your share'};
  return {amt: '', word: 'All handed over'};
}
const yourPart = (h: Head) =>
  h.left
    ? leftWords(h.name, h.left)
    : h.part === null
      ? 'Your share'
      : `Your ${pct(h.part ?? NaN)}`;
const leftWords = (name: string, left: {at: string; removed: boolean}) =>
  `You ${left.removed ? 'were removed from' : 'left'} ${name} on ${isoDay(left.at.slice(0, 10))}`;

const homeRow = (h: Head) => {
  const x = homeFigure(h);
  return html`<a class="bhead" href="/budget/${h.id}"><span class="what">${h.name}</span>
    <span class="amt">${x.amt}<small>${x.amt ? ' ' : ''}${x.word}</small></span>
    <span class="kind">${yourPart(h)}</span></a>`;
};

// A head's figure: left, saved or over, what it's of, and its bar (build.md, Months).
function figure(h: Head): {amt: number; word: string; of: number; bar: number} {
  const over = h.balance < 0;
  if (h.kind === 'monthly') {
    const amount = readers.num(h.amount, 'amount');
    return {
      amt: h.balance,
      word: over ? 'over' : 'left',
      of: amount,
      bar: over ? 100 : 100 * (1 - h.balance / amount),
    };
  }
  const of = headOf(h);
  if (spentEarly(h))
    return {
      amt: h.balance,
      word: over ? 'over' : 'left',
      of,
      bar: (100 * h.month.put) / of,
    };
  return {
    amt: h.balance,
    word: over ? 'over' : 'saved',
    of,
    bar: over ? 100 : (100 * h.balance) / of,
  };
}

/**
 * What a head's figure is of: a target's amount, or what it gets each time.
 *
 * @param h - The head.
 * @returns The amount, in the head's currency.
 */
const headOf = (h: Head): number =>
  h.kind === 'target'
    ? (h.month?.target ?? readers.num(h.target, 'target'))
    : readers.num(h.amount, 'amount');

// A laptop shows "left of ₹8,000.00" over the head's line; a phone "left" over "of ₹8,000.00".
const headRow = (h: Head, next: string) => {
  if (h.kind === HOME_KIND) return homeRow(h);
  const x = figure(h);
  const of = `of ${money(x.of, h)}`;
  const phone = spentEarly(h)
    ? `${money(h.month.put, h)} ${of} put in`
    : h.month?.state === 'waiting'
      ? `${of}. Waiting for a choice`
      : of;
  const small =
    (x.word === 'left' && spentEarly(h)) ||
    (x.word === 'over' && h.kind !== 'monthly')
      ? x.word
      : html`${x.word}<span class="lap"> ${x.word === 'over' ? money(x.of, h) : of}</span>`;
  const gap =
    h.holding && h.holding.gap > 0
      ? `${money(h.holding.gap, h)} not moved yet`
      : null; // agreed in part 5
  return html`<a class="bhead" href="/budget/${h.id}"><span class="what">${h.name}${sticker(h.sticker, `head-${h.id}`, 'tint')}</span>
    <span class="amt ${x.amt < 0 ? 'over' : ''}">${signed(x.amt, h)}<small>${small}</small></span>
    <span class="kind">${gap ?? html`<span class="lap">${headLine(h, next)}</span><span class="ph">${phone}</span>`}</span>
    <span class="bar-m"><i class=${x.amt < 0 ? 'full' : ''} style=${styleMap({width: `${Math.max(0, Math.min(100, x.bar))}%`})}></i></span>
    ${x.amt < 0 ? html`<span class="stamp over">Over</span>` : nothing}</a>`;
};

// --- a budget head's page ------------------------------------------------------------------------------------------

export function headPage(app: App): TemplateResult {
  const b = budgetOf(app);
  if (!b) return html`${error(app.error)}`;
  const id = app.path.split('/')[2];
  const h = b.heads.find(x => x.id === id);
  if (!h)
    return html`<h1 class="title">Not in Budget</h1><p class="lede">This budget head isn't in ${wsName(app.workspace)} any more. <a class="link" href="/budget">Budget</a></p>`;
  const v = state(app);
  if (v.entriesFor !== `${id}:${app.generation}`) {
    v.entriesFor = `${id}:${app.generation}`;
    void call('headEntries', app.current, id).then(
      rows => {
        v.entries = rows;
        app.requestUpdate();
      },
      (e: unknown) => {
        app.error = sentence(e);
        app.requestUpdate();
      }
    );
  }
  const months = h.months;
  const day = b.monthDay ?? 1;
  // Each entry under its own month; one dated before the head's first month counts in that month (build.md, Months).
  const byMonth = new Map<string, HeadEntry[]>();
  for (const e of v.entries ?? []) {
    const m = flowMonth(readers.str(e.date, 'date'), months[0].start, day); // as months.ts counts it (review C.3.5)
    byMonth.set(m, [...(byMonth.get(m) ?? []), e]);
  }
  if (h.kind === HOME_KIND) return homePage(app, h, v.entries ?? []);
  const group = b.groups.find(g => g.id === h.group);
  const earner = may(app, 'head');
  const x = figure(h);
  const of = headOf(h);
  const there = (n: number) =>
    `${Math.max(0, Math.floor((100 * n) / of))}% there`;
  const ahead = html`${h.stop && !h.stop.open ? html`<div class="notice ${h.stopped ? 'quiet' : 'info'}"><i></i><p>${stoppedWords(h, h.stop)}.</p></div>` : nothing}
    ${h.stop?.open ? html`<div class="notice"><i></i><p>It was to close from ${monthWord(h.stop.name)}, but had ${money(Math.abs(h.stop.left), h)} ${h.stop.left < 0 ? 'over' : 'left'} on its first day, so it stays open.</p></div>` : nothing}
    ${h.came.map(
      c =>
        html`<p class="small-note">${
          c.started
            ? `${c.name} stopped from ${monthWord(c.fromName)}: ${money(c.n, h)} came in from it.`
            : `${c.name} goes into it from ${monthWord(c.fromName)}, with what it has then.`
        } Its later spends count here.</p>`
    )}
    ${h.planned && !h.stop ? html`<div class="notice info"><i></i><p>From ${monthWord(h.planned.name)}: ${planWords(h, h.planned)}. ${h.planned.reason}${h.planned.note ? `: ${h.planned.note}` : ''}.</p></div>` : nothing}
    ${h.answeredIn ? html`<div class="notice quiet"><i></i><p>Answered in ${h.answeredIn.reason}, from ${monthWord(h.answeredIn.name)}.</p>${may(app, 'draft') ? html`<a class="link" href="/budget/drafts/${h.answeredIn.draft}">Open</a>` : nothing}</div>` : nothing}`;
  const top = html`<a class="back" href="/budget"><ib-icon name="back"></ib-icon>Budget</a><h1 class="title">${h.name}</h1>
    <p class="lede">${group?.name ?? 'No group'}. ${headLede(h)} <a class="link" href="/history/head/${h.id}">History</a></p>
    <p class="big-amt ${x.amt < 0 ? 'over' : ''}">${signed(x.amt, h)} <span class="big-sub">${x.amt < 0 ? 'over' : isLongTerm(h) && !spentEarly(h) ? 'saved' : 'left'}</span></p>
    ${
      !isLongTerm(h) || x.amt < 0
        ? nothing
        : spentEarly(h)
          ? html`<p class="help">${money(h.month.put, h)} of ${money(of, h)} put in, ${there(h.month.put)}.</p>`
          : html`<p class="help">Of ${money(of, h)}, ${there(h.balance)}.</p>`
    }${ahead}`;
  const lines = (
    m: Month,
    i: number
  ) => html`<p class="sub-h">${monthWord(m.name)}</p><div class="group">
      ${i ? html`<div class="kv"><span>Carried over from ${monthWord(months[i - 1].name)}</span><span class="amt ${m.carried < 0 ? 'over' : ''}">${signed(m.carried, h)}</span></div>` : nothing}
      <div class="kv"><span>Given for ${monthWord(m.name)}</span><span class="amt">${money(m.given, h)}</span></div>
      ${sums(m)}</div>
    ${days(byMonth.get(m.start) ?? [])}`;
  const sums = (
    m: Pick<Month, 'movedIn' | 'movedOut' | 'spent' | 'refunded'>
  ) => html`${m.movedIn ? html`<div class="kv"><span>Moved in</span><span class="amt">${money(m.movedIn, h)}</span></div>` : nothing}
    ${m.movedOut ? html`<div class="kv"><span>Moved out</span><span class="amt">${money(m.movedOut, h)}</span></div>` : nothing}
    <div class="kv"><span>Spent</span><span class="amt">${money(m.spent, h)}</span></div>
    ${m.refunded ? html`<div class="kv"><span>Refunded</span><span class="amt in">+${money(m.refunded, h)}</span></div>` : nothing}`;
  const days = (list: HeadEntry[]) => {
    const d = new Map<string, HeadEntry[]>();
    for (const e of list) {
      const date = readers.str(e.date, 'date');
      d.set(date, [...(d.get(date) ?? []), e]);
    }
    return [...d].map(
      ([date, es]) =>
        html`<p class="day">${isoDay(date)}</p><div class="list">${es.map(e => headEntryRow(app, h, e))}</div>`
    );
  };
  // A yearly head's year: twelve months from its first month, as far as it's gone.
  const now = months.findIndex(m => m.start === h.month.start);
  const year =
    h.kind === 'yearly' ? months.slice(now - (now % 12), now + 1) : [];
  const total = (k: 'given' | 'movedIn' | 'movedOut' | 'spent' | 'refunded') =>
    year.reduce((n, m) => n + m[k], 0);
  const yearView = year.length
    ? html`<p class="sub-h">${monthWord(year[0].name)} to ${monthWord(addMonths(year[0].name, 11))}</p>
    <div class="group"><div class="kv"><span>Given</span><span class="amt">${money(total('given'), h)}</span></div>
      ${sums({movedIn: total('movedIn'), movedOut: total('movedOut'), spent: total('spent'), refunded: total('refunded')})}</div>`
    : nothing;
  const list = [...months.entries()].toReversed().map(([i, m]) => lines(m, i));
  if (!h.used) {
    return html`${top}${heldIn(app, h)}${list}<p class="help">Nothing recorded against it yet, so it can still be changed or deleted.</p>
      ${
        earner
          ? html`<p class="foot-links"><button class="link" @click=${() => void headSheet(app, h)}>Edit budget head</button>
        <button class="link danger" @click=${() => deleteHeadSheet(app, h)}>Delete budget head</button></p>`
          : nothing
      }${error(app.error)}`;
  }
  return html`${top}
    ${may(app, 'move') ? html`<p class="row-l"><button class="pill quiet" @click=${() => void moveSheet(app, undefined, h.id)}>Move money</button></p>` : nothing}
    ${
      earner
        ? html`<p class="foot-links"><button class="link" @click=${() => renameSheet(app, h)}>Rename</button>
      <button class="link" @click=${() =>
        groupPicker(app, b, h.group, g =>
          app.run(async () => {
            await call('editHead', app.current, h.id, {group: g});
            app.closeSheet();
          })
        )}>Change group</button>${may(app, 'draft') && b.month ? html` <button class="link" @click=${() => planNext(app, b, h.id)}>Change its amount in a draft</button>` : nothing}</p>`
        : nothing
    }
    ${heldIn(app, h)}${yearView}${list}${error(app.error)}`;
}

// Where a head that stops goes (step 5, part 2): "Merged into Groceries in January: ₹1,250.00".
function stoppedWords(h: Head, s: NonNullable<Head['stop']>): string {
  const when = monthWord(s.name);
  const n = (x: {n: number}) => (s.started ? `: ${money(x.n, h)}` : '');
  if (s.how === 'close')
    return h.stopped ? `Closed from ${when}` : `Closes from ${when}`;
  const to = s.into.map(x => `${x.name ?? 'a head'}${n(x)}`).join(', ');
  return `${h.stopped ? (s.how === 'merge' ? 'Merged' : 'Split') : s.how === 'merge' ? 'Merges' : 'Splits'} into ${to} from ${when}`;
}

// A used head's name changes at once, by any earner (17a; 4a in the checklist).
function renameSheet(app: App, h: Head): void {
  const v = {name: h.name};
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      if (!v.name.trim()) throw new Error('Give it a name');
      await call('editHead', app.current, h.id, {name: v.name.trim()});
      app.closeSheet();
    });
  };
  app.openSheet(
    () => html`<h2 class="title small">Rename ${h.name}</h2>
    <form @submit=${save} novalidate><div class="group"><label class="field"><span>Name</span><input maxlength=${NAME_MAX} .value=${v.name} autofocus
      @input=${(e: Event) => {
        v.name = readers.elementOf(e.target, HTMLInputElement).value;
      }}></label></div>
      <p class="help">Its entries and months keep it, under its new name.</p>${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Save</button></div></form>`
  );
}

// Your Home head's page: your share of each of the household's heads this month, and what you've handed over. It stays
// after you leave, with its history, and can't be deleted (6d).
function homePage(app: App, h: Head, entries: HeadEntry[]): TemplateResult {
  const x = homeFigure(h);
  const now = h.months.find(m => m.start === h.month.start) ?? h.month;
  const handed = entries.filter(e => readers.str(e.date, 'date') >= now.start);
  const share = h.share?.month === now.start ? h.share : null;
  return html`<a class="back" href="/budget"><ib-icon name="back"></ib-icon>Budget</a><h1 class="title">${h.name}</h1>
    <p class="lede">${h.left ? `${leftWords(h.name, h.left)}. It gets no more shares.` : `${yourPart(h)} of ${h.name}'s budget heads`}</p>
    <p class="big-amt">${x.amt} <span class="big-sub">${x.word}</span></p>
    ${h.left && may(app, 'move') ? html`<p class="row-l"><button class="pill quiet" @click=${() => void moveSheet(app, undefined, h.id)}>Move money</button></p>` : nothing}
    ${
      share
        ? html`<p class="sub-h">Your share this month</p><div class="group">
      ${share.heads.map(s => html`<div class="kv"><span>${s.name}</span><span class="amt">${money(s.amount, h)}</span></div>`)}
      <div class="kv"><span class="total">All of it</span><span class="amt total">${money(share.amount, h)}</span></div></div>`
        : nothing
    }
    ${
      handed.length
        ? html`<p class="sub-h">Handed over</p><div class="list">${handed.map(
            e => html`<div class="entry"><span class="ico neutral"><ib-icon name=${e.kind === 'spend' ? 'cart' : 'swap'}></ib-icon></span>
      <span><span class="what">${copyTitle({...e, moved: e.moved})}</span><span class="meta">${e.moved < 0 ? 'From' : 'Into'} ${e.accountName ?? 'an account'}, ${isoDay(readers.str(e.date, 'date'))}</span></span>
      <span class="amt ${e.moved > 0 ? 'in' : ''}">${e.moved > 0 ? '+' : ''}${money(Math.abs(e.moved), h)}</span></div>`
          )}</div>`
        : nothing
    }
    ${error(app.error)}`;
}

export function headEntryRow(app: App, h: Unit, e: HeadEntry): TemplateResult {
  const into = e.moved > 0;
  const note = optStr(e.note, 'note');
  const was = e.wasHead ? ` (was ${e.wasHead})` : ''; // a head that stopped into this one (3a, PR 2)
  const [icon, title, meta] =
    e.type === 'spend'
      ? [
          'cart',
          `${note || 'Spend'}${was}`,
          `From ${e.accountName ?? 'an account'}`,
        ]
      : e.type === 'refund'
        ? [
            'in',
            'Refund',
            `Into ${e.accountName ?? 'an account'}${note ? `. ${note}` : ''}`,
          ]
        : e.type === 'emi'
          ? [
              'loan',
              `EMI, ${e.loanName ?? 'a loan'}`,
              `From ${e.accountName ?? 'an account'}${note ? `. ${note}` : ''}`,
            ]
          : [
              'swap',
              into
                ? `From ${e.fromName ?? NOT_GIVEN}`
                : `To ${e.toName ?? NOT_GIVEN}`,
              note || (into ? 'Moved in' : 'Moved out'),
            ];
  const open = () =>
    e.type === 'move'
      ? void moveSheet(app, e)
      : e.type === 'emi'
        ? void emiSheet(app, readers.str(e.loan, 'loan'), {e})
        : void spendSheet(app, e.type === 'refund' ? 'refund' : 'spend', e);
  const opens = e.type === 'move' || may(app, e.type, 'update');
  const inner = html`<span class="ico neutral"><ib-icon name=${icon}></ib-icon></span><span><span class="what">${title}</span>
    <span class="meta">${e.unsent ? `${meta}. Not sent yet` : meta}</span></span><span class="amt ${into ? 'in' : ''}">${into ? '+' : ''}${money(Math.abs(e.moved), h)}</span>`;
  return opens
    ? html`<button class="entry" @click=${open}>${inner}</button>`
    : html`<div class="entry">${inner}</div>`;
}

// --- adding a budget head: the month's day first, then Home's ratio, each once (build.md, Months and Home's ratio) ---

// main: the main currency, asked first when there's none yet, since a head in another one also says what it is in it.
export async function startHead(
  app: App,
  main = readers.opt(readers.str)(app.workspace?.currency)
): Promise<void> {
  const b = await call('budget', app.current, localDay()).catch(
    (e: unknown) => {
      app.error = sentence(e);
      app.requestUpdate();
      return null;
    }
  );
  if (!b) return;
  if (!main) return mainCurrencySheet(app, c => void startHead(app, c));
  if (b.monthDay === null)
    return monthDaySheet(app, () => void startHead(app, main));
  if (household(app) && !b.ratio.length)
    return void ratioSheet(app, () => void startHead(app, main));
  return void headSheet(app, undefined, main);
}

// Another earner may have set it a moment ago: that's done, then.
const unlessSet = (e: unknown) => {
  if (!readers.isRec(e) || e.code !== 'already_set') throw e;
};

/**
 * The months without a day of the month: a month that starts on it starts on their last day.
 *
 * @param d - The day of the month.
 * @returns Those months, in words.
 */
const without = (d: number) =>
  d === 31
    ? '30 April, and 28 or 29 February'
    : d === 30
      ? '28 or 29 February'
      : '28 February';

function monthDaySheet(app: App, then: () => void): void {
  const v = {day: 1, other: false};
  const title = household(app)
    ? `When does ${wsName(app.workspace)}'s month start?`
    : 'When does your month start?';
  const confirm = () =>
    app.openSheet(
      () => html`<h2 class="title small">Start ${whose(app)} month on the ${ordinal(v.day)}?</h2>
    <p>Every budget head gets its money on the ${ordinal(v.day)}. An earner can change it later, from a month that hasn't started, in the Budget's More.</p>
    ${offline(app, 'This needs')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(form)}>Back</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          await call('setMonthDay', app.current, v.day).catch(unlessSet);
          then();
        })}>Start on the ${ordinal(v.day)}</button></div>`
    );
  const form = (): TemplateResult => html`<h2 class="title small">${title}</h2>
    <p class="help">Usually the day the salary lands. Each budget head gets its money on that day every month.</p>
    <div class="chips" role="radiogroup" aria-label="Day">${[1, 5, 10, 25].map(
      d => html`<label><input type="radio" name="month-day" .checked=${!v.other && v.day === d}
      @change=${() => {
        Object.assign(v, {day: d, other: false});
        app.requestUpdate();
      }}><span>${ordinal(d)}</span></label>`
    )}
      <label><input type="radio" name="month-day" .checked=${v.other} @change=${() => {
        v.other = true;
        app.requestUpdate();
      }}><span>Another day</span></label></div>
    ${
      v.other
        ? html`<div class="group"><label class="field"><span>Day</span><input type="number" min="1" max="31" inputmode="numeric" .value=${String(v.day)}
      @input=${(e: Event) => {
        v.day = Math.min(
          31,
          Math.max(
            1,
            Number(readers.elementOf(e.target, HTMLInputElement).value) || 1
          )
        );
        app.requestUpdate();
      }}></label></div>
      ${v.day > 28 ? html`<p class="help">In months without a ${ordinal(v.day)}, it starts on the last day: ${without(v.day)}.</p>` : nothing}`
        : nothing
    }
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" @click=${confirm}>Start on the ${ordinal(v.day)}</button></div>`;
  app.openSheet(form);
}

// Members' parts as percentages, typed; null when they don't add up to 100%.
/** A member's part of a ratio, in hundredths of a percent. */
type Share = {member: string; part: number};

const parts = (pcts: Record<string, string>): Share[] | null => {
  const out = Object.entries(pcts).map(([member, p]) => ({
    member,
    part: parseAmount(p, 2) ?? -1,
  }));
  return out.every(s => s.part > 0) &&
    out.reduce((sum, s) => sum + s.part, 0) === SHARES
    ? out
    : null;
};
const pct = (part: number) =>
  `${(part / 100).toLocaleString('en-GB', {maximumFractionDigits: 2})}%`;

/** A current member of the household. */
type Member = Result<'members'>[number];

const membersOf = (app: App): Promise<Member[]> => call('members', app.current); // members() lists current members only

/**
 * A member as the ratio's form names them.
 *
 * @param m - The member.
 * @returns "You", their name, or "A member".
 */
const memberLabel = (m: Member) => (m.me ? 'You' : (m.name ?? 'A member'));

async function ratioSheet(app: App, then: () => void): Promise<void> {
  const members = await membersOf(app).catch((): Member[] => []);
  const even = Math.floor(SHARES / Math.max(1, members.length));
  const v = {
    pcts: Object.fromEntries(
      members.map((m, i) => [
        m.userId,
        String((i === 0 ? SHARES - even * (members.length - 1) : even) / 100),
      ])
    ),
  };
  const label = memberLabel;
  const home = wsName(app.workspace);
  const form =
    (): TemplateResult => html`<h2 class="title small">How ${home} shares its budget heads</h2>
    <div class="group">${members.map(
      m => html`<label class="field"><span>${label(m)}</span><span class="line"><input inputmode="decimal" .value=${v.pcts[m.userId]}
      @input=${(e: Event) => {
        v.pcts[m.userId] = readers.elementOf(e.target, HTMLInputElement).value;
      }}><span class="dim">%</span></span></label>`
    )}</div>
    <p class="help">Adds up to 100%. Each head can have its own when it's added.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" @click=${() => {
      if (!parts(v.pcts)) {
        app.error = 'Shares need to add up to 100%';
        app.requestUpdate();
        return;
      }
      app.openSheet(confirm);
    }}>Save the ratio</button></div>`;
  const confirm = (): TemplateResult => {
    const shares = parts(v.pcts)!;
    const said = shares
      .map(
        s =>
          `${label(members.find(m => m.userId === s.member)!)} ${pct(s.part)}`
      )
      .join(', ');
    return html`<h2 class="title small">Save this ratio?</h2><p>${said}. Changes after this go through a draft.</p>
      ${offline(app, 'This needs')}${error(app.error)}
      <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(form)}>Back</button>
        <button class="pill" ?disabled=${app.busy || !app.online} @click=${() =>
          app.run(async () => {
            await call('setRatio', app.current, localDay(), shares).catch(
              unlessSet
            );
            then();
          })}>Save the ratio</button></div>`;
  };
  app.openSheet(form);
}

// --- income (build.md, Income): your own books only; Home's check comes with its members' shares ---------------------------

function incomeCheck(
  app: App,
  b: Budget,
  earner: boolean
): TemplateResult | typeof nothing {
  const i = b.income;
  if (!i)
    return earner
      ? html`<div class="panel sum"><p>Set your expected income to check your budget heads against it.</p>
    <p class="row-l"><button class="pill" @click=${() => expectedSheet(app, b)}>Set expected income</button></p></div>`
      : nothing;
  const [c, m] = [
    {currency: i.currency, minor: minorUnits(i.currency)},
    i.month,
  ];
  const left = m.expected - m.given;
  return html`<div class="panel sum">${left < 0 ? html`<p class="ok-line over">Budget heads get ${money(-left, c)} more than you expect</p>` : html`<p class="ok-line">Your income adds up</p>`}
    <div class="eq"><span>Expected income</span><span class="amt">${money(m.expected, c)}</span><span>Given to budget heads</span><span class="amt">${money(m.given, c)}</span>
      <span class="total">Leftover</span><span class="amt total ${left < 0 ? 'over' : ''}">${signed(left, c)}</span></div>
    <p class="help">${m.days.length ? `Came in so far: ${money(m.cameIn, c)}, on ${daysWord(m.days)}.` : 'Nothing has come in yet this month.'}</p></div>`;
}

// Home's checks (7c, 12, 13): its own income check, with members' shares as expected and what they handed over as came
// in; then each member's share this month and what they've handed over, with what's carried from earlier months.
function homeCheck(
  app: App,
  b: Budget,
  homeMonth: NonNullable<Budget['home']>['month']
): TemplateResult {
  const i = b.income;
  const home = wsName(app.workspace);
  const c = {
    currency: i?.currency ?? app.workspace?.currency ?? '',
    minor: minorUnits(i?.currency ?? app.workspace?.currency ?? 'INR'),
  };
  const members = homeMonth.members;
  /** A member's line in Home's check. */
  type Line = (typeof members)[number];
  const total = members.reduce((n, x) => n + x.share, 0);
  const who = (x: Line) => (x.me ? 'You' : (x.name ?? 'A member'));
  const part = (x: Line) =>
    total ? `${pct(Math.round((SHARES * x.share) / total))}, ` : '';
  const line = (x: Line) =>
    x.carried
      ? `${part(x)}${money(x.share, c)} this month, ${money(Math.abs(x.carried), c)} ${x.carried > 0 ? 'from before' : 'ahead from before'}`
      : `${part(x)}of ${money(x.share, c)}`;
  const said = members
    .filter(x => x.toGo)
    .map(x =>
      x.toGo > 0
        ? x.me
          ? `You have ${money(x.toGo, c)} to go.`
          : `${who(x)} has ${money(x.toGo, c)} to go.`
        : x.me
          ? `You're ${money(-x.toGo, c)} ahead.`
          : `${who(x)} is ${money(-x.toGo, c)} ahead.`
    );
  const m = i?.month;
  const left = m ? m.expected - m.given : 0;
  return html`${
    m
      ? html`<div class="panel sum">${left < 0 ? html`<p class="ok-line over">Budget heads get ${money(-left, c)} more than members' shares</p>` : html`<p class="ok-line">${home}'s income adds up</p>`}
      <div class="eq"><span>Expected from members</span><span class="amt">${money(m.expected, c)}</span><span>Given to budget heads</span><span class="amt">${money(m.given, c)}</span>
        <span class="total">Leftover</span><span class="amt total ${left < 0 ? 'over' : ''}">${signed(left, c)}</span></div>
      <p class="help">${m.days.length ? `Came in so far: ${money(m.cameIn, c)}, on ${daysWord(m.days)}.` : 'Nothing has come in yet this month.'}</p></div>`
      : nothing
  }
    ${
      members.length
        ? html`<p class="sub-h">Handed to ${home} this month</p><div class="group">${members.map(
            x => html`<div class="kv member"><span>${who(x)}${x.left ? ` (left ${home})` : ''}
        <span class="meta">${line(x)}</span></span><span class="amt">${money(x.handed, c)}</span></div>`
          )}</div>
      <p class="help">${said.length ? said.join(' ') : "Everyone's handed over their share."}</p>`
        : nothing
    }`;
}

// Set once, with a confirm, from this month. main: the main currency, when it was set a moment ago.
function expectedSheet(
  app: App,
  b: Budget,
  main = readers.opt(readers.str)(app.workspace?.currency)
): void {
  if (!main) {
    mainCurrencySheet(app, c => expectedSheet(app, b, c));
    return;
  }
  const month = b.month;
  if (!month) return; // the income check is shown only in a month
  const c = {currency: main, minor: minorUnits(main)};
  const v = {amount: ''};
  const name = monthWord(month.name);
  const confirm = (
    units: number
  ): TemplateResult => html`<h2 class="title small">Expect ${money(units, c)} each month?</h2>
    <p>Your income check uses it from ${name}. Changes after this go through a draft.</p>
    ${offline(app, 'This needs')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(form)}>Back</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          await call('setExpected', app.current, month.start, units).catch(
            unlessSet
          );
          app.closeSheet();
        })}>Save expected income</button></div>`;
  const next = (ev: SubmitEvent) => {
    ev.preventDefault();
    const units = parseAmount(v.amount, c.minor);
    if (units && units > 0) {
      app.openSheet(() => confirm(units));
      return;
    }
    app.error = `Type the amount as a number, like ${typedAmount(12000000, c)}`;
    app.requestUpdate();
  };
  const form =
    (): TemplateResult => html`<h2 class="title small">Your expected income</h2>
    <form @submit=${next} novalidate>
      <label class="amount-field"><span class="cur">${currencySymbol(main)}</span><input class="amt-big" inputmode="decimal" aria-label="Expected income" .value=${v.amount}
        @input=${(e: Event) => {
          v.amount = readers.elementOf(e.target, HTMLInputElement).value;
        }} placeholder="0.00" autofocus></label>
      <p class="help">From ${name}</p>
      <p class="help">Used for the income check: what you expect, less what budget heads get, is your leftover.</p>
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill">Save expected income</button></div>
    </form>`;
  app.openSheet(form);
}

// Which account holds each ended month's leftover, oldest first; Save waits for an account for each.
async function leftoverSheet(
  app: App,
  i: NonNullable<Budget['income']>
): Promise<void> {
  const accounts = (
    await call('accounts', app.current).catch((): Result<'accounts'> => [])
  ).filter(
    a =>
      !a.closed &&
      a.currency === i.currency &&
      !LOAN_TYPES.includes(a.type) &&
      !owes(a.type, a.owed === true)
  ); // as the rule (review A.3)
  const months = i.waiting;
  const c = {currency: i.currency, minor: minorUnits(i.currency)};
  const one = months.length === 1;
  const picked: Record<string, string> = {};
  const chips = (m: (typeof months)[number]) =>
    html`<div class="chips" role="radiogroup" aria-label=${`${monthWord(m.name)}'s leftover`}>${accounts.map(
      a => html`<label>
    <input type="radio" name="left-${m.start}" .checked=${picked[m.start] === a.id} @change=${() => {
      picked[m.start] = a.id;
      app.requestUpdate();
    }}><span>${a.name}</span></label>`
    )}</div>`;
  const save = () =>
    app.run(async () => {
      await call(
        'answerLeftovers',
        app.current,
        months.map(m => ({month: m.start, account: picked[m.start]})),
        localDay()
      );
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">${one ? `${monthWord(months[0].name)}'s leftover` : 'Your leftovers'}</h2>
    ${one ? html`<p class="big-amt">${money(months[0].amount, c)}</p>` : nothing}
    ${
      accounts.length
        ? html`<p>${one ? 'Which account holds it?' : 'Which account holds each one?'}</p>
      ${months.map(m => html`${one ? nothing : html`<h3 class="sub-h">${monthWord(m.name)}, ${money(m.amount, c)}</h3>`}${chips(m)}`)}`
        : html`<p>Add an account to say where ${one ? 'it is' : 'they are'}.</p>`
    }
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Later</button>
      ${
        accounts.length
          ? html`<button class="pill" ?disabled=${app.busy || months.some(m => !picked[m.start])} @click=${save}>Save</button>`
          : html`<button class="pill" @click=${() => startAdding(app)}>Add account</button>`
      }</div>`
  );
}

// --- a budget head's form ----------------------------------------------------------------------------------------------

const KINDS: Array<[key: string, label: string]> = [
  ['monthly', 'Monthly'],
  ['yearly', 'Yearly'],
  ['years', 'Every few years'],
  ['target', 'Target'],
];
const REFILL: Array<[key: boolean, label: string]> = [
  [true, 'What it holds'],
  [false, "What's been put in"],
];

export async function headSheet(
  app: App,
  h?: Head,
  main = readers.opt(readers.str)(app.workspace?.currency)
): Promise<void> {
  const [b, members] = await Promise.all([
    call('budget', app.current, localDay()),
    household(app) ? membersOf(app) : Promise.resolve([]),
  ]).catch((): [null, Member[]] => [null, []]);
  if (!b) return;
  const currency = h?.currency ?? main ?? 'INR';
  const unit = {currency, minor: h?.minor ?? 2};
  const ratio = b.ratio.at(-1)?.shares ?? [];
  const [amount, target, amountMain] = [
    optNum(h?.amount, 'amount'),
    optNum(h?.target, 'target'),
    optNum(h?.amount_main, 'amount_main'),
  ];
  const by = optStr(h?.by, 'by');
  const v = {
    name: h?.name ?? '',
    group: h?.group ?? b.groups[0]?.id ?? '',
    currency,
    kind: h?.kind ?? 'monthly',
    amount: amount ? typedAmount(amount, unit) : '',
    every: String(optNum(h?.every, 'every') || 3),
    target: target ? typedAmount(target, unit) : '',
    by: by ? by.slice(0, 7) : '',
    refill: readers.opt(readers.bool)(h?.refill, 'refill') ?? null,
    own: !!h?.shares?.length,
    amountMain:
      amountMain && main
        ? typedAmount(amountMain, {currency: main, minor: minorUnits(main)})
        : '',
    pcts: Object.fromEntries(
      (h?.shares?.length ? h.shares : ratio).map(s => [
        s.member,
        String(s.part / 100),
      ])
    ),
  };
  /** The head form's fields that are typed. */
  type Typed = 'name' | 'amount' | 'every' | 'target' | 'by' | 'amountMain';
  const set = (k: Typed) => (e: Event) => {
    v[k] = readers.elementOf(e.target, HTMLInputElement).value;
    app.requestUpdate();
  };
  const groups = b.groups;
  const day = b.monthDay ?? 1;
  const first = monthName(monthStart(localDay(), day), day); // a target's month: this one or later
  const label = (id: string) =>
    id === meHex(app)
      ? 'You'
      : (members.find(m => m.userId === id)?.name ?? 'A member');
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const name = v.name.trim();
      if (!name) throw new Error('Name the budget head');
      if (Array.from(name).length > NAME_MAX)
        throw new Error(`Keep the name to ${NAME_MAX} characters`);
      if (!v.group) throw new Error('Pick a group');
      const minor = h?.minor ?? minorUnits(v.currency);
      const units = (s: string) => parseAmount(s, minor);
      const example = `Type the amount as a number, like ${typedAmount(800000, {currency: v.currency, minor})}`;
      const fields: wire.Fields = {name, group: v.group, kind: v.kind};
      if (v.kind === 'target') {
        const t = units(v.target);
        if (!t || t <= 0) throw new Error(example);
        if (!/^\d{4}-\d{2}$/.test(v.by))
          throw new Error('Pick a date for the target');
        if (v.by < first) throw new Error('Pick this month or a later one');
        if (v.refill === null)
          throw new Error('Pick what counts toward the target');
        Object.assign(fields, {
          target: t,
          by: monthEnd(v.by),
          refill: v.refill,
        });
      } else {
        const a = units(v.amount);
        if (!a || a <= 0) throw new Error(example);
        fields.amount = a;
        if (v.kind === 'years')
          fields.every = Math.min(50, Math.max(2, Number(v.every) || 2));
      }
      if (needsMain(v.currency, main)) {
        // its amount in the main currency too, for the income check
        const n = parseAmount(v.amountMain, minorUnits(main));
        if (!n || n <= 0)
          throw new Error(`Add its amount in ${currencyName(main, true)}`);
        fields.amount_main = n;
      }
      if (v.own) {
        const shares = parts(v.pcts);
        if (!shares) throw new Error('Shares need to add up to 100%');
        fields.shares = shares;
      }
      if (h) {
        const changed = changedFields(fields, h);
        if (Object.keys(changed).length)
          await call('editHead', app.current, h.id, changed);
        app.closeSheet();
      } else {
        const id = await call('addHead', app.current, {
          ...fields,
          currency: v.currency,
          from: localDay(),
        });
        app.closeSheet();
        app.go(`/budget/${id}`);
      }
    });
  };
  const render = (): TemplateResult => {
    const cur = {
      currency: v.currency,
      minor: h?.minor ?? minorUnits(v.currency),
    };
    const month =
      v.kind === 'target'
        ? perMonth(
            {
              ...cur,
              kind: 'target',
              target: parseAmount(v.target, cur.minor) ?? 0,
              by: `${v.by || first}-01`,
              refill: v.refill === true,
              months: h?.months,
            },
            localDay(),
            day
          )
        : perMonth({
            ...cur,
            kind: v.kind,
            amount: parseAmount(v.amount, cur.minor) ?? 0,
            every: Number(v.every) || 2,
          });
    const typed = parseAmount(v.target, cur.minor);
    const goal =
      typed && typed > 0 ? formatAmount(typed, cur.currency, cur.minor) : ''; // the target as typed, for the help line
    const amountField = (k: Typed, labelText: string) =>
      html`<label class="field"><span>${labelText}</span><input class="amt-in" inputmode="decimal" .value=${v[k]} @input=${set(k)} placeholder=${formatAmount(0, cur.currency, cur.minor)}></label>`;
    const group = groups.find(g => g.id === v.group);
    return html`<h2 class="title small">${h ? 'Edit budget head' : 'Add a budget head'}</h2>
      <form @submit=${save} novalidate>
        <div class="group">
          <label class="field"><span>Name</span><input .value=${v.name} @input=${set('name')} required ?autofocus=${!h}></label>
          <button type="button" class="field" @click=${() =>
            groupPicker(app, b, v.group, g => {
              v.group = g;
              app.openSheet(render);
            })}><span>Group</span>
            <span><i class="dot ${gc(group)}"></i>${group?.name ?? 'Pick a group'}</span></button>
          ${
            h
              ? html`<div class="field"><span>Currency</span><span class="dim">${currencyName(currency)}</span></div>`
              : html`<button type="button" class="field" @click=${() =>
                  pickCurrency(
                    app,
                    c => {
                      v.currency = c;
                      app.openSheet(render);
                    },
                    () => app.openSheet(render)
                  )}>
              <span>Currency</span><span>${currencyName(v.currency)}</span></button>`
          }
        </div>
        <h3 class="sub-h">How often</h3>
        <div class="seg" role="radiogroup" aria-label="How often">${KINDS.map(
          ([
            k,
            l,
          ]) => html`<label><input type="radio" name="head-kind" .checked=${v.kind === k}
          @change=${() => {
            v.kind = k;
            app.requestUpdate();
          }}><span>${l}</span></label>`
        )}</div>
        <div class="group">
          ${v.kind === 'monthly' ? amountField('amount', 'A month') : v.kind === 'yearly' ? amountField('amount', 'A year') : nothing}
          ${v.kind === 'years' ? html`<label class="field"><span>Every</span><span class="line"><input type="number" min="2" max="50" inputmode="numeric" .value=${v.every} @input=${set('every')}><span class="dim">years</span></span></label>${amountField('amount', 'Each time')}` : nothing}
          ${v.kind === 'target' ? html`${amountField('target', 'Save')}<label class="field"><span>By</span><input type="month" .value=${v.by} min=${first} @input=${set('by')}></label>` : nothing}
          ${
            needsMain(v.currency, main)
              ? html`<label class="field"><span>${inMain(main)}</span><input class="amt-in" inputmode="decimal" .value=${v.amountMain} @input=${set('amountMain')}
            placeholder=${formatAmount(0, main, minorUnits(main))}></label>`
              : nothing
          }
        </div>
        ${needsMain(v.currency, main) ? html`<p class="help">${household(app) ? `${wsName(app.workspace)}'s` : 'Your'} income check counts it in ${currencyName(main, true)}.</p>` : nothing}
        ${
          v.kind === 'target'
            ? html`<h3 class="sub-h">What counts toward the target</h3>
          <div class="seg" role="radiogroup" aria-label="What counts toward the target">${REFILL.map(
            ([
              k,
              l,
            ]) => html`<label><input type="radio" name="head-refill" .checked=${v.refill === k}
            @change=${() => {
              v.refill = k;
              app.requestUpdate();
            }}><span>${l}</span></label>`
          )}</div>
          ${
            v.refill === null || !goal || !/^\d{4}-\d{2}$/.test(v.by)
              ? nothing
              : html`<p class="help">${
                  v.refill
                    ? `If you spend from it, that's saved again, so it holds ${goal} by ${monthOf(v.by)}.`
                    : `If you spend from it, that's fine: it stops once ${goal} has gone in.`
                }</p>`
          }`
            : nothing
        }
        ${
          v.kind === 'target' && month
            ? html`<p class="help">${formatAmount(month, cur.currency, cur.minor)} a month for now, worked out again each month from what's left to save.</p>`
            : v.kind === 'yearly' || v.kind === 'years'
              ? html`<p class="help">${month ? `${formatAmount(month, cur.currency, cur.minor)} a month.` : 'Spread monthly.'}</p>`
              : nothing
        }
        ${
          household(app) && Object.keys(v.pcts).length
            ? html`<h3 class="sub-h">Shared in ${wsName(app.workspace)}</h3>
          ${
            v.own
              ? html`<div class="group">${Object.keys(v.pcts).map(
                  id => html`<label class="field"><span>${label(id)}</span><span class="line"><input inputmode="decimal" .value=${v.pcts[id]}
              @input=${(e: Event) => {
                v.pcts[id] = readers.elementOf(
                  e.target,
                  HTMLInputElement
                ).value;
                app.requestUpdate();
              }}><span class="dim">%</span></span></label>`
                )}</div>
            <p class="help">Just for this head. Adds up to 100%.</p>`
              : html`<div class="split">${(cut => ratio.map(s => html`<div>${label(s.member)}, ${pct(s.part)}<span class="amt">${formatAmount(cut.get(s.member) ?? 0, cur.currency, cur.minor)}</span></div>`))(split(month, ratio))}</div>
            <p class="help">From ${wsName(app.workspace)}'s ratio. <button type="button" class="link" @click=${() => {
              v.own = true;
              app.requestUpdate();
            }}>Change for this head</button></p>`
          }`
            : nothing
        }
        ${offline(app, 'Budget heads need')}${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online}>${h ? 'Save changes' : 'Add budget head'}</button></div>
        ${h ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() => deleteHeadSheet(app, h, render)}>Delete budget head</button></p>` : nothing}
      </form>`;
  };
  app.openSheet(render);
}

function deleteHeadSheet(app: App, h: Head, back?: () => TemplateResult): void {
  app.openSheet(
    () => html`<h2 class="title small">Delete this budget head?</h2>
    <p>Nothing is recorded against it, so nothing else changes. The Log keeps a row saying who deleted it.</p>
    ${offline(app, 'Budget heads need')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => (back ? app.openSheet(back) : app.closeSheet())}>Keep it</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          await call('deleteHead', app.current, h.id);
          app.closeSheet();
          app.go('/budget');
        })}>Delete budget head</button></div>`
  );
}

// --- groups --------------------------------------------------------------------------------------------------------

function groupPicker(
  app: App,
  b: Pick<BudgetData, 'groups'>,
  picked: string,
  done: (id: string) => void
): void {
  app.openSheet(
    () => html`<h2 class="title small">Group</h2>
    <div class="list">${b.groups.map(
      g => html`<button class="pick" @click=${() => done(g.id)}><span><i class="dot ${gc(g)}"></i>${g.name}</span>
      ${g.id === picked ? html`<ib-icon name="tick" aria-label="Picked"></ib-icon>` : nothing}</button>`
    )}</div>
    ${error(app.error)}
    <p class="row-l"><button class="pill quiet" @click=${() =>
      groupSheet(app, undefined, g => {
        b.groups.push({...g, heads: []});
        done(g.id);
      })}>New group</button></p>`
  );
}

// Edit group (design.md): a name and one of the colours. New groups start neutral. It goes only while it's empty.
/** A group as its sheet edits it. */
type GroupIn = {id: string; name: string; colour?: unknown; heads: unknown[]};
/** A group just made, with what it was made with. */
type NewGroup = {id: string; name: string; colour: string};

function groupSheet(app: App, g?: GroupIn, made?: (g: NewGroup) => void): void {
  const v = {
    name: g?.name ?? '',
    colour: optStr(g?.colour, 'colour') ?? 'neutral',
  };
  const render =
    (): TemplateResult => html`<h2 class="title small">${g ? 'Edit group' : 'New group'}</h2>
    ${g ? html`<p class="help">${historyLink(app, 'group', g.id)}</p>` : nothing}
    <form @submit=${(e: SubmitEvent) => {
      e.preventDefault();
      void app.run(async () => {
        const name = v.name.trim();
        if (!name) throw new Error('Name the group');
        if (Array.from(name).length > NAME_MAX)
          throw new Error(`Keep the name to ${NAME_MAX} characters`);
        if (g)
          await call('editGroup', app.current, g.id, {name, colour: v.colour});
        else
          made?.({
            id: await call('addGroup', app.current, name, v.colour),
            name,
            colour: v.colour,
          });
        if (g || !made) app.closeSheet();
      });
    }} novalidate>
      <div class="group"><label class="field"><span>Name</span><input .value=${v.name} @input=${(
        e: Event
      ) => {
        v.name = readers.elementOf(e.target, HTMLInputElement).value;
      }} required autofocus></label></div>
      <h3 class="sub-h">Colour</h3>
      <div class="swatches groups" role="radiogroup" aria-label="Group colour">${GROUPS.map(
        ([id, name]) =>
          html`<label class="sw g-${id}" title=${name}><input type="radio" name="group-colour" aria-label=${id === 'neutral' ? 'Neutral, the default' : name}
          .checked=${v.colour === id} @change=${() => {
            v.colour = id;
            app.requestUpdate();
          }}><i></i></label>`
      )}</div>
      <p class="small-note">${GROUPS.find(([id]) => id === v.colour)![1]}. The first circle is neutral, the default for new groups.</p>
      ${offline(app, 'Groups need')}${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy || !app.online}>Save</button></div>
      ${
        g && !g.heads.length
          ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() =>
              app.openSheet(
                () => html`<h2 class="title small">Delete this group?</h2>
        <p>It has no budget heads, so nothing else changes.</p>${offline(app, 'Groups need')}${error(app.error)}
        <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(render)}>Keep it</button>
          <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() =>
            app.run(async () => {
              await call('deleteGroup', app.current, g.id);
              app.closeSheet();
            })}>Delete group</button></div>`
              )}>Delete group</button></p>`
          : nothing
      }
    </form>`;
  app.openSheet(render);
}

// --- spends and refunds: they work offline -----------------------------------------------------------------------------

/** A spend or refund to edit or confirm, as the screens pass it: its own fields are read where used. */
export type SpendEntry = ByWhom & {
  id?: string;
  unsent?: boolean;
  account?: unknown;
  head?: unknown;
  amount?: unknown;
  amount_head?: unknown;
  amount_main?: unknown;
  date?: unknown;
  note?: unknown;
  tags?: unknown;
};

/** An account a spend can be from or a refund into: yours, or a member's that Home may use. */
type SpendAccount = {
  id: string;
  name: string;
  currency: string;
  minor: number;
  opened: string;
  closed: boolean;
  type?: string;
  member?: boolean;
  mine?: boolean;
  ownerName?: string | null;
};

/**
 * Read the value of the input or select an event came from.
 *
 * @param target - The event's target.
 * @returns Its value.
 */
const fieldValue = (target: EventTarget | null): string =>
  target instanceof HTMLSelectElement
    ? target.value
    : readers.elementOf(target, HTMLInputElement).value;

export async function spendSheet(
  app: App,
  type: 'spend' | 'refund',
  e?: SpendEntry,
  preset?: {
    account?: string;
    head?: string;
    confirm?: string;
    entry?: SpendEntry;
  }
): Promise<void> {
  const [b, own, theirs, used] = await Promise.all([
    call('budget', app.current, localDay()),
    call('accounts', app.current),
    household(app) ? call('memberAccounts', app.current) : [],
    usedTags(app),
  ]).catch(
    (): [null, Result<'accounts'>, Result<'memberAccounts'>, string[]] => [
      null,
      [],
      [],
      [],
    ]
  );
  if (!b) return;
  // A member's account Home may use counts as theirs, handed over (version 9). Shown by its label, "Partner's Credit card".
  const members: SpendAccount[] = theirs.map(a => ({...a, name: a.label}));
  const mine: SpendAccount[] = own;
  const open = [
    ...mine.filter(a => !a.closed && !LOAN_TYPES.includes(a.type ?? '')),
    ...members.filter(a => !a.closed),
  ]; // loans wait for EMIs (14b)
  const recent = b.recent; // your latest spends' and refunds' heads, on any device (16a)
  const accounts = new Map([...mine, ...members].map(a => [a.id, a]));
  const heads = new Map(
    b.heads
      .filter(h => h.kind !== HOME_KIND || h.id === e?.head)
      .map(h => [h.id, h])
  ); // not your Home head: it's your share
  const spend = type === 'spend';
  const whoseWords = (a: SpendAccount) =>
    a.mine
      ? ['Your own account', 'yours', "you've"]
      : [
          `${a.ownerName ?? 'A member'}'s own account`,
          `${a.ownerName ?? 'theirs'}'s`,
          `${a.ownerName ?? 'they'} has`,
        ];
  const presetAccount = preset?.account;
  const main = readers.opt(readers.str)(app.workspace?.currency);
  const typedMain = optNum(e?.amount_main, 'amount_main');
  const v = {
    ...(e
      ? {
          amount: typedAmount(
            readers.num(e.amount, 'amount'),
            accounts.get(readers.str(e.account, 'account')) ?? {
              currency: 'XXX',
              minor: 2,
            }
          ),
          account: readers.str(e.account, 'account'),
          head: readers.str(e.head, 'head'),
          date: readers.str(e.date, 'date'),
          note: optStr(e.note, 'note') ?? '',
          amountHead: e.amount_head
            ? typedAmount(
                readers.num(e.amount_head, 'amount_head'),
                heads.get(readers.str(e.head, 'head')) ?? {
                  currency: 'XXX',
                  minor: 2,
                }
              )
            : '',
        }
      : {
          amount: '',
          account:
            presetAccount !== undefined &&
            open.some(a => a.id === presetAccount)
              ? presetAccount
              : (open[0]?.id ?? ''),
          head: preset?.head ?? recent.find(id => heads.has(id)) ?? '',
          date: localDay(),
          note: '',
          amountHead: '',
        }),
    tags: [
      ...readers.listOf(e?.tags ?? preset?.entry?.tags ?? [], readers.str),
    ],
    tagText: '',
    amountMain:
      typedMain && main
        ? typedAmount(typedMain, {currency: main, minor: minorUnits(main)})
        : '',
  };
  // Version 24 (15b): from an account not in the main currency, its amount there too; the head's amount when that's in it.
  const askMain = (a?: SpendAccount, h?: Head) =>
    !!(a && h && main && needsMain(a.currency, main) && h.currency !== main);
  const p = preset?.entry; // a waiting occurrence, to change before confirming (5a)
  const pAccount = p && accounts.get(readers.str(p.account, 'account'));
  if (p && pAccount) {
    const pHead = heads.get(readers.str(p.head, 'head'));
    Object.assign(v, {
      amount: typedAmount(readers.num(p.amount, 'amount'), pAccount),
      account: readers.str(p.account, 'account'),
      head: readers.str(p.head, 'head'),
      date: readers.str(p.date, 'date'),
      note: optStr(p.note, 'note') ?? '',
      amountHead:
        p.amount_head && pHead
          ? typedAmount(readers.num(p.amount_head, 'amount_head'), pHead)
          : '',
    });
  }
  const rep = newRepeat();
  /** The spend form's fields that are typed or picked. */
  type Typed =
    | 'amount'
    | 'account'
    | 'date'
    | 'note'
    | 'amountHead'
    | 'amountMain';
  const set = (k: Typed) => (ev: Event) => {
    v[k] = fieldValue(ev.target);
    app.requestUpdate();
  };
  const words = spend ? 'spend' : 'refund';
  const me = meHex(app);
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const a = accounts.get(v.account);
      const h = heads.get(v.head);
      if (!h) throw new Error('Pick a budget head');
      if (!a) throw new Error('Pick an account');
      const units = parseAmount(v.amount, a.minor);
      if (!units || units <= 0)
        throw new Error(
          `Type the amount as a number, like ${typedAmount(184250, a)}`
        );
      const two = needsSecond(a.currency, h.currency);
      const unitsHead = two ? parseAmount(v.amountHead, h.minor) : null;
      if (two && (!unitsHead || unitsHead <= 0))
        throw new Error('Type both amounts');
      if (v.date < a.opened)
        throw new Error(
          `Pick a day from ${isoDay(a.opened)}, when ${a.name} starts`
        );
      const note = v.note.trim();
      if (Array.from(note).length > NOTE_MAX)
        throw new Error(`Keep the note to ${NOTE_MAX} characters`);
      const fields: wire.Fields = {
        account: v.account,
        head: v.head,
        amount: units,
        date: v.date,
        ...(two && unitsHead
          ? {amount_head: unitsHead}
          : e?.amount_head
            ? {amount_head: 0}
            : {}),
        ...(note || e?.note ? {note} : {}),
        ...tagsToSave(v, e),
      };
      if (askMain(a, h)) {
        // asked of a new one, or one whose account, head or head amount changes; old ones may stay without
        const n = parseAmount(v.amountMain, minorUnits(main!));
        const needed =
          !e ||
          ['account', 'head', 'amount_head'].some(
            k => k in changedFields(fields, e)
          );
        if (n && n > 0) fields.amount_main = n;
        else if (needed)
          throw new Error(`Add its amount in ${currencyName(main!, true)}`);
      }
      if (e) {
        const changed = changedFields(fields, e);
        if (Object.keys(changed).length)
          await call(
            'editEntry',
            app.current,
            type,
            readers.str(e.id, 'id'),
            changed
          );
      } else if (preset?.confirm)
        await call('confirmDue', app.current, preset.confirm, fields);
      else if (rep.on) await saveRepeating(app, type, fields, rep);
      else await call('addEntry', app.current, type, fields);
      app.closeSheet();
    });
  };
  const render = (): TemplateResult => {
    const a = accounts.get(v.account);
    const h = heads.get(v.head);
    const two = !!(a && h && needsSecond(a.currency, h.currency));
    const chips = [
      ...new Set(
        [v.head, ...recent, ...b.heads.map(x => x.id)].filter(
          id => id && heads.has(id)
        )
      ),
    ].slice(0, 3);
    const by = e?.unsent
      ? 'Not sent yet'
      : e?.by
        ? html`${byLine('Added by', e, me)}.${historyLink(app, type, readers.str(e.id, 'id'))}`
        : '';
    return html`<h2 class="title small">${e ? `Edit ${words}` : spend ? 'Add spend' : 'Refund'}</h2>
      <form @submit=${save} novalidate>
        <label class="amount-field"><span class="cur">${spend ? '' : '+'}${a ? currencySymbol(a.currency) : ''}</span>
          <input class="amt-big" inputmode="decimal" aria-label=${two ? `${spend ? 'Out of' : 'Into'} ${a.name}` : 'Amount'} .value=${v.amount} @input=${set('amount')} placeholder="0.00" ?autofocus=${!e}></label>
        <div class="chips" role="radiogroup" aria-label="Budget head">${chips.map(
          id => html`<label><input type="radio" name="head" .checked=${v.head === id}
          @change=${() => {
            v.head = id;
            app.requestUpdate();
          }}><span>${heads.get(id)!.name}</span></label>`
        )}
          <button type="button" class="chip" @click=${() =>
            pickHead(
              app,
              b,
              id => {
                v.head = id;
                app.openSheet(render);
              },
              () => app.openSheet(render)
            )}>More heads</button></div>
        <div class="group">
          <label class="field"><span>${spend ? 'From' : 'Into'}</span><select @change=${set('account')}>${open.map(x => html`<option value=${x.id} ?selected=${x.id === v.account}>${x.name}</option>`)}</select></label>
          ${two ? html`<label class="field"><span>${spend ? 'From' : 'To'} ${h.name}</span><input class="amt-in" inputmode="decimal" .value=${v.amountHead} @input=${set('amountHead')} placeholder=${formatAmount(0, h.currency, h.minor)}></label>` : nothing}
          ${askMain(a, h) ? html`<label class="field"><span>${inMain(main!)}</span><input class="amt-in" inputmode="decimal" .value=${v.amountMain} @input=${set('amountMain')} placeholder=${formatAmount(0, main!, minorUnits(main!))}></label>` : nothing}
          <label class="field"><span>When</span><input type="date" .value=${v.date} min=${a?.opened ?? nothing} @input=${set('date')} required></label>
          <label class="field"><span>Note</span><input .value=${v.note} @input=${set('note')}></label>
          ${!e && spend && !preset?.confirm && may(app, 'rule') ? repeatRows(app, rep, v.date) : nothing}
        </div>
        ${tagField(app, v, used)}
        ${askMain(a, h) ? html`<p class="help">The ${a!.type === 'card' ? 'card' : 'account'} isn't in ${currencyName(main!, true)}, so its amount there is asked too, for sums in it.</p>` : nothing}
        ${two ? html`<p class="help">The ${a.type === 'card' ? 'card' : 'account'} and the budget head are in different currencies, so both amounts are asked.</p>` : nothing}
        ${
          a?.member
            ? html`<p class="help">${
                spend
                  ? `${whoseWords(a)[0]}, so this counts as ${whoseWords(a)[1]}: handed to ${wsName(app.workspace)}.`
                  : `${whoseWords(a)[0]}, so it comes off what ${whoseWords(a)[2]} handed to ${wsName(app.workspace)}.`
              }</p>`
            : nothing
        }
        ${by ? html`<p class="small-note">${by}</p>` : nothing}
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy}>${e ? 'Save changes' : `Save ${words}`}</button></div>
        ${app.online ? nothing : html`<p class="small-note">Saved on this ${deviceWord()}. It syncs when you're back online.</p>`}
        ${
          e && may(app, type, 'delete')
            ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() =>
                app.openSheet(
                  () => html`<h2 class="title small">Delete this ${words}?</h2>
          <p>Its account and its budget head change back. The Log keeps a row saying who deleted it.</p>${error(app.error)}
          <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(render)}>Keep it</button>
            <button class="pill danger" ?disabled=${app.busy} @click=${() =>
              app.run(async () => {
                await call(
                  'deleteEntry',
                  app.current,
                  type,
                  readers.str(e.id, 'id')
                );
                app.closeSheet();
              })}>Delete ${words}</button></div>`
                )}>Delete ${words}</button></p>`
            : nothing
        }
      </form>`;
  };
  app.openSheet(render);
}

// Every budget head, by group, with what each has left.
function pickHead(
  app: App,
  b: Pick<BudgetData, 'groups'>,
  done: (id: string) => void,
  back: () => void
): void {
  app.openSheet(
    () => html`<h2 class="title small">Pick a budget head</h2>
    ${b.groups
      .filter(g => g.heads.length && !isHomeGroup(g))
      .map(
        g => html`<p class="day"><i class="dot ${gc(g)}"></i>${g.name}</p>
      <div class="list">${g.heads
        .filter(h => h.kind !== HOME_KIND)
        .map(
          h => html`<button class="pick" @click=${() => done(h.id)}><span>${h.name}</span>
        <span class="amt ${h.balance < 0 ? 'over' : ''}">${signed(h.balance, h)} ${h.balance < 0 ? 'over' : isLongTerm(h) && !spentEarly(h) ? 'saved' : 'left'}</span></button>`
        )}</div>`
      )}
    <div class="actions"><button class="pill quiet" @click=${back}>Back</button></div>`
  );
}

// --- moves: between two heads, or to or from what's not yet given to one. Never changed: deleted and made again --------

/** A move between budget heads, to show: its own fields are read where used. */
export type MoveIn = ByWhom & {
  id?: string;
  from?: unknown;
  to?: unknown;
  fromName?: string | null;
  toName?: string | null;
  amount?: unknown;
  date?: unknown;
  note?: unknown;
};

export async function moveSheet(
  app: App,
  m?: MoveIn,
  into?: string
): Promise<void> {
  const b = await call('budget', app.current, localDay()).catch(() => null);
  if (!b) return;
  const heads = new Map(b.heads.map(h => [h.id, h]));
  if (m) {
    const [from, to] = [optStr(m.from, 'from'), optStr(m.to, 'to')];
    moveView(
      app,
      {
        ...m,
        fromName: m.fromName ?? heads.get(from ?? '')?.name,
        toName: m.toName ?? heads.get(to ?? '')?.name,
      },
      heads.get(to ?? from ?? '')
    );
    return;
  }
  const v = {
    amount: '',
    from: '',
    to: into ?? b.heads[0]?.id ?? '',
    date: localDay(),
    note: '',
    amountMain: '',
  };
  const main = readers.opt(readers.str)(app.workspace?.currency);
  // To or from what's not given yet, a head in another currency also asks the amount in the main one (build.md, Income).
  const needMain = (h?: Unit) =>
    !!(h && needsMain(h.currency, main) && !(v.from && v.to));
  /** The move form's fields that are typed or picked. */
  type Typed = 'amount' | 'from' | 'to' | 'date' | 'note' | 'amountMain';
  const set = (k: Typed) => (ev: Event) => {
    v[k] = fieldValue(ev.target);
    app.requestUpdate();
  };
  const options = (picked: string) =>
    html`<option value="" ?selected=${!picked}>${NOT_GIVEN}</option>${b.groups.map(
      g => html`<optgroup label=${g.name}>
    ${g.heads.map(h => html`<option value=${h.id} ?selected=${h.id === picked}>${h.name}</option>`)}</optgroup>`
    )}`;
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const [from, to] = [heads.get(v.from), heads.get(v.to)];
      if (v.from === v.to || (!from && !to))
        throw new Error('Pick two different budget heads');
      if (from && to && from.currency !== to.currency)
        throw new Error('Those budget heads are in different currencies');
      const h = (to ?? from)!;
      const units = parseAmount(v.amount, h.minor);
      if (!units || units <= 0)
        throw new Error(
          `Type the amount as a number, like ${typedAmount(200000, h)}`
        );
      const inMainUnits = needMain(h)
        ? parseAmount(v.amountMain, minorUnits(main!))
        : null;
      if (needMain(h) && (!inMainUnits || inMainUnits <= 0))
        throw new Error(`Add its amount in ${currencyName(main!, true)}`);
      const note = v.note.trim();
      if (Array.from(note).length > NOTE_MAX)
        throw new Error(`Keep the note to ${NOTE_MAX} characters`);
      await call('addMove', app.current, {
        ...(from ? {from: v.from} : {}),
        ...(to ? {to: v.to} : {}),
        amount: units,
        date: v.date,
        ...(note ? {note} : {}),
        ...(inMainUnits ? {amount_main: inMainUnits} : {}),
      });
      app.closeSheet();
    });
  };
  app.openSheet(() => {
    const h = heads.get(v.to) ?? heads.get(v.from);
    return html`<h2 class="title small">Move between budget heads</h2>
      <form @submit=${save} novalidate>
        <label class="amount-field"><span class="cur">${h ? currencySymbol(h.currency) : ''}</span>
          <input class="amt-big" inputmode="decimal" aria-label="Amount" .value=${v.amount} @input=${set('amount')} placeholder="0.00" autofocus></label>
        <div class="group">
          <label class="field"><span>From</span><select @change=${set('from')}>${options(v.from)}</select></label>
          <label class="field"><span>Into</span><select @change=${set('to')}>${options(v.to)}</select></label>
          ${
            needMain(h)
              ? html`<label class="field"><span>${inMain(main!)}</span><input class="amt-in" inputmode="decimal" .value=${v.amountMain} @input=${set('amountMain')}
            placeholder=${formatAmount(0, main!, minorUnits(main!))}></label>`
              : nothing
          }
          <label class="field"><span>When</span><input type="date" .value=${v.date} @input=${set('date')} required></label>
          <label class="field"><span>Note</span><input .value=${v.note} @input=${set('note')}></label>
        </div>
        ${app.online ? nothing : html`<p class="help">You're offline. Moves need a connection: add it when you're back.</p>`}${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online}>Move money</button></div>
      </form>`;
  });
}

function moveView(app: App, m: MoveIn, h: Unit | undefined): void {
  const me = meHex(app);
  const note = optStr(m.note, 'note');
  const view =
    (): TemplateResult => html`<h2 class="title small">${m.to ? `Into ${m.toName ?? 'a budget head'}` : `Out of ${m.fromName ?? 'a budget head'}`}</h2>
    <p class="big-amt">${h ? money(readers.num(m.amount, 'amount'), h) : ''}</p>
    <div class="group"><div class="kv"><span>${m.to ? 'From' : 'To'}</span><span>${(m.to ? m.fromName : m.toName) ?? NOT_GIVEN}</span></div>
      <div class="kv"><span>When</span><span>${isoDay(readers.str(m.date, 'date'))}</span></div>${note ? html`<div class="kv"><span>Note</span><span>${note}</span></div>` : nothing}</div>
    <p class="small-note">${byLine('Moved by', m, me)}</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button></div>
    ${
      may(app, 'move', 'delete')
        ? html`<p class="foot-links"><button class="link danger" @click=${() =>
            app.openSheet(
              () => html`<h2 class="title small">Delete this move?</h2>
      <p>The money goes back where it came from. The Log keeps a row saying who deleted it.</p>${offline(app, 'Moves need')}${error(app.error)}
      <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(view)}>Keep it</button>
        <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() =>
          app.run(async () => {
            await call('deleteMove', app.current, readers.str(m.id, 'id'));
            app.closeSheet();
          })}>Delete move</button></div>`
            )}>Delete move</button></p>`
        : nothing
    }`;
  app.openSheet(view);
}

// --- the ratio question: when someone joins or leaves, earners set the shares from the next month (6a, 6b, 6c, 11) ------

// Home's ratio first, if it no longer covers every member, then each head with its own shares, each from the same month.
// There's no Later: until it's answered, the old ratio holds. All of it is saved together, at the last step.
function ratioQuestion(
  app: App,
  b: BudgetData,
  home: NonNullable<BudgetData['home']>,
  ask: NonNullable<NonNullable<BudgetData['home']>['ask']>
): TemplateResult {
  const day = b.monthDay ?? 1;
  const name = wsName(app.workspace);
  const from = monthWord(monthName(ask.from, day));
  if (asked.ratio?.key !== JSON.stringify(ask)) {
    asked.ratio = {key: JSON.stringify(ask), names: {}, step: 0, answers: []};
    void call('members', app.current).then(
      list => {
        const r = asked.ratio;
        if (!r) return;
        for (const x of list)
          r.names[x.userId] = x.me ? 'You' : (x.name ?? 'A member');
        r.ids = list.map(x => x.userId); // today's members, someone who just joined included (review A.18)
        app.requestUpdate();
      },
      () => {}
    );
  }
  const q = asked.ratio;
  const label = (id: string | null) =>
    q.names[id ?? ''] ?? (id === meHex(app) ? 'You' : 'A member');
  // Until today's members load: the month's, with whoever joined and without whoever left, so the inputs don't change.
  const members =
    q.ids ??
    [
      ...new Set([
        ...home.month.members.filter(x => !x.left).map(x => x.member),
        ...ask.joined,
      ]),
    ].filter(m => !ask.left.includes(m));
  const ratioNeeded = ask.joined.length > 0 || ask.left.length > 0;
  /** One step of the question: Home's ratio, or a head's own shares; was: the shares until then. */
  type Step =
    | {kind: 'ratio'; was: Array<{member: string | null; part: number}>}
    | ((typeof ask.heads)[number] & {kind: 'head'; was: Share[]});
  const steps: Step[] = [
    ...(ratioNeeded ? [{kind: 'ratio' as const, was: ask.until}] : []),
    ...ask.heads.map(h => ({kind: 'head' as const, ...h, was: h.shares})),
  ];
  const step = steps[q.step];
  const even = Math.floor(SHARES / Math.max(1, members.length));
  // Each step starts at the new ratio once it's typed, or an even split.
  const start = () =>
    q.answers[0] && ratioNeeded
      ? Object.fromEntries(
          q.answers[0].map(s => [s.member, String(s.part / 100)])
        )
      : Object.fromEntries(
          members.map((id, i) => [
            id,
            String(
              (i === 0 ? SHARES - even * (members.length - 1) : even) / 100
            ),
          ])
        );
  q.pcts ??= start();
  const until = (list: Array<{member: string | null; part: number}>) => {
    const said = list.map(s => `${label(s.member)} ${pct(s.part)}`);
    return said.length > 1
      ? `${said.slice(0, -1).join(', ')} and ${said.at(-1)}`
      : (said[0] ?? '');
  };
  const names = (ids: string[]) => ids.map(label).join(' and ');
  const title =
    step.kind === 'ratio'
      ? [
          ask.joined.length ? `${names(ask.joined)} joined ${name}` : '',
          ask.left.length ? `${names(ask.left)} left ${name}` : '',
        ]
          .filter(Boolean)
          .join(', and ')
      : `${step.name}'s own shares`;
  const next = () =>
    app.run(async () => {
      const shares = parts(q.pcts ?? {});
      if (!shares) throw new Error('Shares need to add up to 100%');
      q.answers[q.step] = shares;
      if (q.step + 1 < steps.length) {
        q.step += 1;
        q.pcts = start();
        return;
      }
      const ratio = ratioNeeded ? q.answers[0] : null;
      const heads = steps.flatMap((s, i) =>
        s.kind === 'head' ? [{id: s.id, shares: q.answers[i]}] : []
      );
      await call('setShares', app.current, ratio, heads, title, localDay());
      home.ask = null; // not offered again before the reload
    });
  return html`<div class="panel asking"><h2 class="title small">${title}</h2>
    <p>${step.kind === 'ratio' ? `How should ${name}'s budget heads be shared from ${from}?` : `From ${from}. ${name}'s ratio is filled in; change it if ${step.name} differs.`}</p>
    <div class="group">${members.map(
      id => html`<label class="field"><span>${label(id)}</span><span class="line"><input inputmode="decimal" .value=${q.pcts?.[id] ?? ''}
      @input=${(e: Event) => {
        if (q.pcts)
          q.pcts[id] = readers.elementOf(e.target, HTMLInputElement).value;
      }}><span class="dim">%</span></span></label>`
    )}</div>
    <p class="help">${step.kind === 'ratio' ? 'Adds up to 100%. ' : ''}It goes into the draft for ${from}, to make live there. Until then, ${until(step.was)}.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill" ?disabled=${app.busy} @click=${next}>Add to ${from}'s draft</button></div>
    <p class="foot-links">${signedInAs(app)}</p></div>`;
}

// --- a target's question: reached, or its month passed short (build.md, Targets' choices) ------------------------------

// An earner's oldest waiting question in this workspace, asked on any screen before anything else; null when there's none.
// Spenders aren't asked: their Budget shows "Waiting for a choice".
/** The ratio question's progress: members' names, today's members, the step, its answers, and what's typed. */
type RatioAsk = {
  key: string;
  names: Record<string, string>;
  ids?: string[];
  step: number;
  answers: Share[][];
  pcts?: Record<string, string>;
};
/** A target's form: raise it or give it more time, with what's typed. */
type TargetForm = {kind: string; target: string; by: string};
/** The question asked before anything else, and what's known for it. */
type Asked = {
  ws?: string;
  key?: string;
  id?: string;
  b?: BudgetData;
  form?: TargetForm | null;
  ratio?: RatioAsk;
};
const asked: Asked = {};
// Whether a question is up, without fetching or drawing it: for the keyboard, on every key (review C.2.9).
export const asking = (app: App): boolean =>
  asked.ws === app.current &&
  asked.key === `${app.current}:${app.generation}` &&
  may(app, 'head', 'update') &&
  !!(asked.b?.home?.ask || asked.b?.waiting.length);

export function question(app: App): TemplateResult | null {
  if (!may(app, 'head', 'update')) return null;
  const [ws, key] = [app.current, `${app.current}:${app.generation}`];
  if (asked.key !== key) {
    asked.key = key;
    void call('budget', ws, localDay()).then(
      b => {
        if (asked.key !== key) return;
        const q = b.waiting[0];
        const id = q && `${q.head}:${q.start}:${q.ask}`;
        if (id !== asked.id) Object.assign(asked, {id, form: null}); // a sync keeps an open form; a new question doesn't
        Object.assign(asked, {b, ws});
        app.requestUpdate();
      },
      () => {}
    );
  }
  const b = asked.b;
  if (asked.ws !== ws || !b) return null;
  if (b.home?.ask) return ratioQuestion(app, b, b.home, b.home.ask); // before a target's question, which waits behind it
  const w = b.waiting[0];
  if (!w) return null;
  const h = b.heads.find(x => x.id === w.head)!;
  const [target, by, has] = [
    money(w.target ?? 0, h),
    monthOf(w.by ?? ''),
    money(w.carried, h),
  ];
  const next = monthWord(b.month?.next ?? w.name);
  const answer = (c: wire.Fields) =>
    app.run(async () => {
      await call(
        'answerTarget',
        app.current,
        h.id,
        {month: w.start, ...c},
        localDay()
      );
      b.waiting = b.waiting.slice(1); // not offered again before the reload
      asked.form = null;
    });
  const pick = (
    icon: string,
    what: string,
    meta: string,
    go: () => void
  ) => html`<button class="item" ?disabled=${app.busy} @click=${go}><span class="ico neutral"><ib-icon name=${icon}></ib-icon></span>
    <span><span class="what">${what}</span><span class="meta">${meta}</span></span><span></span></button>`;
  const choices =
    w.ask === 'short'
      ? [
          pick(
            'in',
            'Give it the rest',
            `${money(w.need ?? 0, h)} in ${next}`,
            () => void answer({choice: 'rest'})
          ),
          pick(
            'plus',
            'Give it more time',
            'Pick a new month to reach it by',
            () => form('more_time')
          ),
          pick(
            'tick',
            'Stop here',
            `It keeps ${has} and gets nothing more`,
            () => void answer({choice: 'stop'})
          ),
        ]
      : [
          h.refill
            ? pick(
                'star',
                "Stop until something's spent",
                `It gets nothing while it holds ${target}`,
                () => void answer({choice: 'pause'})
              )
            : nothing,
          pick(
            'plus',
            'Raise the target',
            'A new amount, and a new month if you like',
            () => form('raise')
          ),
          pick(
            'tick',
            'Stop for good',
            'It gets nothing more',
            () => void answer({choice: 'stop'})
          ),
        ];
  const form = (kind: string) => {
    asked.form = {kind, target: '', by: ''};
    app.requestUpdate();
  };
  const f = asked.form;
  // The last target and month the rules check a new one against: the head's, as every answer so far left them.
  const last = targetNow({target: h.target, by: h.by, choices: h.choices});
  const after = addMonths(last.by, 1);
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    if (!f) return;
    const c: wire.Fields = {choice: f.kind};
    if (f.kind === 'raise') {
      const t = parseAmount(f.target, h.minor);
      if (!t || t <= last.target) {
        app.error = `Make it more than ${money(last.target, h)}`;
        app.requestUpdate();
        return;
      }
      c.target = t;
    }
    if (f.by || f.kind === 'more_time') {
      if (!/^\d{4}-\d{2}$/.test(f.by) || f.by < after) {
        app.error = `Pick a month after ${monthOf(last.by)}`;
        app.requestUpdate();
        return;
      }
      c.by = monthEnd(f.by);
    }
    void answer(c);
  };
  const set = (k: 'target' | 'by') => (e: Event) => {
    if (f) f[k] = readers.elementOf(e.target, HTMLInputElement).value;
  };
  const title =
    w.ask === 'short'
      ? `${h.name} didn't reach ${target} by ${by}`
      : `${h.name} has reached ${target}`;
  return html`<div class="panel asking"><h2 class="title small">${title}</h2>
    ${w.again ? html`<p class="help">Something dated earlier changed this, so ${h.name} asks again.</p>` : nothing}
    ${
      f
        ? html`<form @submit=${save} novalidate><div class="group">
        ${f.kind === 'raise' ? html`<label class="field"><span>New target</span><input class="amt-in" inputmode="decimal" @input=${set('target')} placeholder=${formatAmount(0, h.currency, h.minor)}></label>` : nothing}
        <label class="field"><span>By</span><input type="month" min=${after} @input=${set('by')}></label></div>
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => {
          asked.form = null;
          app.error = '';
          app.requestUpdate();
        }}>Back</button>
          <button class="pill" ?disabled=${app.busy}>${f.kind === 'raise' ? 'Raise the target' : 'Give it more time'}</button></div></form>`
        : html`<p>${w.ask === 'short' ? `It has ${has}. ` : ''}What should it do from ${next}?</p><div class="list kinds">${choices}</div>
        <p class="help">Your answer goes into the draft for ${next}, and counts once that's made live. ${monthWord(w.name)} gets nothing more.</p>${error(app.error)}`
    }
    <p class="foot-links">${signedInAs(app)}</p></div>`;
}
