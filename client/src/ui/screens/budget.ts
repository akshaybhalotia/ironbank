// The Budget screens (build.md, Step 3).
// This file holds the budget heads in groups, and the page of each head.
// It also holds the forms for heads, groups, the day when the month starts,
// the ratio of Home, spends, refunds and moves.
// Spends and refunds work offline. The other forms work only with a
// connection.
import {html, nothing, type TemplateResult} from 'lit';
import {styleMap} from 'lit/directives/style-map.js';
import type {App} from '../app.ts';
import type {Result} from '../../tallybound.ts';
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

/** A currency and its minor units: the unit that shows an amount. */
type Unit = {currency: string; minor: number};
/** The data that the `budget` call of the engine gives. */
type BudgetData = Result<'budget'>;
/** A budget head, with the sticker that Budget shows next to its name. */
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
/** An entry on the page of a budget head. */
type HeadEntry = Result<'headEntries'>[number];
/** The stickers that this workspace earned. */
type Stickers = Awaited<ReturnType<typeof loadStickers>>;

/** The data that the Budget screens keep while their path is open. */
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

/**
 * Write an amount in its currency.
 *
 * @param units - The amount, in minor units.
 * @param h - The unit.
 * @returns The amount as text.
 */
const money = (units: number, h: Unit) =>
  formatAmount(units, h.currency, h.minor);
/**
 * Write an amount, with a minus sign if it is less than zero.
 *
 * @param units - The amount, in minor units.
 * @param h - The unit.
 * @returns The amount as text.
 */
const signed = (units: number, h: Unit) =>
  `${units < 0 ? '−' : ''}${money(Math.abs(units), h)}`;
const NOT_GIVEN = 'Not yet given to a budget head';
/**
 * Write a number as an ordinal, for example "1st" or "22nd".
 *
 * @param n - The number.
 * @returns The ordinal.
 */
export const ordinal = (n: number): string =>
  `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
/**
 * Give the CSS class for the color of a group.
 *
 * The class sets `--g` and `--g-bg` (tokens.css).
 *
 * @param g - The group, or undefined.
 * @returns The class, or `g-neutral` if the group has no color.
 * @throws `Malformed` if the `colour` of the group is not text.
 */
const gc = (g?: Readonly<Record<string, unknown>>) =>
  `g-${optStr(g?.colour, 'colour') ?? 'neutral'}`;
/**
 * Find if the open workspace is a household.
 *
 * @param app - The app.
 * @returns `true` for a household.
 */
const household = (app: App) => app.workspace?.kind === 'household';
/**
 * Give the word for the owner of the money.
 *
 * @param app - The app.
 * @returns The name of the household with "'s", or "your".
 */
const whose = (app: App) =>
  household(app) ? `${wsName(app.workspace)}'s` : 'your';

/**
 * Get the budget, the stickers, and the number of spends with no head.
 *
 * Keep them in the state of the screen. If an error occurs, the screen
 * shows the error.
 *
 * @param app - The app.
 */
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

/**
 * Give the budget, and start to load it one time for each generation.
 *
 * @param app - The app.
 * @returns The budget, or undefined before it loads.
 */
function budgetOf(app: App): Budget | undefined {
  loadOnce(state(app), app, () => void load(app));
  return state(app).budget;
}

/**
 * Give the budget that the Budget screen loaded, but do not load it.
 *
 * @param app - The app.
 * @returns The budget, or undefined before it loads.
 */
export function shownBudget(app: App): Budget | undefined {
  return state(app).budget;
}

/**
 * Show the FAB that adds an entry, if the user can add entries.
 *
 * @param app - The app.
 * @returns The button, or `nothing` if the user cannot add entries.
 */
const fabFor = (app: App) =>
  mayAdd(app)
    ? html`<button class="pill fab" @click=${() => addList(app, () => startAdding(app))}><ib-icon name="plus"></ib-icon>${addLabel(app)}</button>`
    : nothing;
/**
 * Show the same button next to the title on a laptop.
 *
 * Books and the Log do the same.
 *
 * @param app - The app.
 * @returns The button, or `nothing` if the user cannot add entries.
 */
const addFor = (app: App) =>
  mayAdd(app)
    ? html`<button class="pill add" @click=${() => addList(app, () => startAdding(app))}><ib-icon name="plus"></ib-icon>${addLabel(app)} <kbd>N</kbd></button>`
    : nothing;

/**
 * Show the Budget screen: the budget heads in their groups.
 *
 * @param app - The app.
 * @returns The screen.
 * @throws Malformed if a field has an incorrect type.
 */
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
  // The title is "Budget" until there is a first head.
  const m = b.heads.length ? b.month : null;
  // The money that is left this month, for each currency, from the monthly
  // heads only. The other heads show the money that they saved.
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
  // Budget asks about the leftover of a month each time that it opens, until a
  // member answers. "Later" closes the question until the next time that
  // Budget opens (build.md, Income).
  if (m && earner && income?.waiting.length && !v.leftoverAsked && !app.sheet) {
    // This includes the leftover of Home (13c).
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
        ? html`<div class="notice info"><i></i><p>${v.headless} imported ${v.headless === 1 ? 'spend must have' : 'spends must have'} a budget head.</p>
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

/**
 * Show the list "Long-term money to move" (build.md, Long-term money).
 *
 * For each long-term head, the list shows the money of this month to move
 * into the account that holds it (5a, 5b).
 * "Not now" hides the list until the next time that Budget opens (33a).
 * The list stays until the month ends.
 *
 * @param app - The app.
 * @param b - The budget.
 * @returns The list, or `nothing` if there is no money to move, or if the
 *   user selected "Not now".
 */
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

/**
 * Where the money of a long-term head is: its holding, or its row in the money
 * to move.
 */
type Holding = NonNullable<Head['holding']>;
/**
 * The data that "Record transfer" fills in from: a long-term head with its
 * holding, or its row in the money to move.
 */
type ForTransfer =
  | {
      id: string;
      name: string;
      currency: string;
      minor: number;
      holding: Holding;
    }
  | BudgetData['toMove'][number];

/**
 * Open the transfer form, filled in for a long-term head (19a).
 *
 * @param app - The app.
 * @param x - The head with its holding, as `budget()` gives it, or its row in
 *   the money to move.
 * @param amount - The amount to move.
 * @param from - The account to move from, or null.
 * @param to - The account to move into, or null.
 */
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

/**
 * Show where the money of a long-term head is (4a, 13b, 16b).
 *
 * The list shows each account and the money that it holds. Then it tells if
 * this agrees with the money that the head saved.
 *
 * @param app - The app.
 * @param h - The budget head.
 * @returns The list, or `nothing` if there is no data to show.
 */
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
        ? html`<p class="help over">${rows.filter(r => r.n > 0).length > 1 ? 'Its accounts hold' : `${most?.name ?? 'Its accounts'} holds`} ${money(-x.gap, h)} more than it has saved.</p>`
        : owed.length
          ? nothing
          : html`<p class="help">The same as the saved amount.</p>`;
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
    ${owed.map(r => html`<p class="help">${h.name} owes ${r.name} ${money(-r.n, h)}. Each month's money for ${h.name} goes into it until ${h.name} owes nothing.</p>`)}
    ${line}
    ${x.starts.map(st => html`<p class="small-note">${st.name} had ${money(st.amount, h)} for it before tallybound.${earner ? html` <button class="link" @click=${() => deleteHeldSheet(app, h, st)}>Delete</button>` : nothing}</p>`)}
    ${
      earner
        ? html`<p class="foot-links">${transfer ? html`<button class="link" @click=${transfer}>Record transfer</button>` : nothing}
      <button class="link" @click=${() => heldSheet(app, h, x)}>Add an account</button></p>`
        : nothing
    }`;
}

/**
 * Show the sheet that adds the money that a head had in an account (6b).
 *
 * This is money that the long-term head had before tallybound.
 * A user cannot change this money. The user can only delete it and add it
 * again (12a).
 *
 * @param app - The app.
 * @param h - The long-term budget head.
 * @param holding - The holding of the head.
 */
function heldSheet(app: App, h: Head, holding: Holding): void {
  const taken = new Set(holding.starts.map(x => x.account));
  const open = holding.accounts.filter(a => !taken.has(a.id));
  const v = {account: open[0]?.id ?? '', amount: ''};
  /**
   * Add the money from the form to the holding.
   *
   * @param ev - The `submit` event of the form.
   */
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
            v.amount = readers.fieldValue(e.target);
          }} placeholder=${money(0, h)}></span></label></div>
      <p class="help">Money that was there before you started with tallybound. To fix it later, delete it and add it again.</p>
      ${offline(app, 'do this')}${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
        <button class="pill" ?disabled=${app.busy || !app.online}>Save</button></div></form>`
        : html`<p>Every account that can hold ${h.name}'s money says what it had: in ${currencyName(h.currency, true)}, not a card or a loan.</p>
      <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button></div>`
    }`
  );
}

/**
 * Show the sheet that deletes the money that an account had for a head.
 *
 * @param app - The app.
 * @param h - The budget head.
 * @param st - The money that the account had for the head before tallybound.
 */
function deleteHeldSheet(
  app: App,
  h: Head,
  st: Holding['starts'][number]
): void {
  app.openSheet(
    () => html`<h2 class="title small">Delete what ${st.name} had?</h2>
    <p>${st.name} had ${money(st.amount, h)} for ${h.name} before tallybound. If you delete it, tallybound removes that amount from what it holds. You can add it again.</p>
    ${offline(app, 'do this')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          await call('deleteHeld', app.current, st.id);
          app.closeSheet();
        })}>Delete</button></div>`
  );
}

/**
 * Find if a group is the group of your Home heads, "Households".
 *
 * tallybound makes this group for you, and you cannot edit it.
 *
 * @param g - The group.
 * @returns `true` if the group has heads, and all of them are Home heads.
 */
const isHomeGroup = (g: {heads: Array<{kind: string}>}) =>
  g.heads.length > 0 && g.heads.every(h => h.kind === HOME_KIND);

/**
 * Show the panel that asks for the month's day first.
 *
 * The months of your Home head follow the month's day of your books. Thus,
 * the panel asks for this day first (17a). If there is no main currency, it
 * asks for the main currency before the day.
 *
 * @param app - The app.
 * @returns The panel.
 */
const dayFirst = (
  app: App
) => html`<div class="panel sum"><p>Your share of each household goes into a budget head here, month by month. First, when does your month start?</p>
  <p class="row-l"><button class="pill" @click=${() => {
    /**
     * Show the sheet that sets the month's day, then load the budget again.
     *
     * @returns `undefined`.
     */
    const day = () =>
      monthDaySheet(app, () => {
        app.closeSheet();
        void load(app);
      });
    return app.workspace?.currency
      ? day()
      : mainCurrencySheet(app, () => day());
  }}>Set the day</button></p></div>`;

/**
 * Give the figure of your Home head (build.md, Your Home head).
 *
 * The figure shows the money "to hand over", the money that is "more than
 * your share", or "All given".
 * An amount that is ahead shows in plain ink, never in red.
 * After you leave, the money that is left stays until you move or spend it.
 *
 * @param h - The Home head.
 * @returns The amount, and the word after it.
 */
function homeFigure(h: Head): {amt: string; word: string} {
  if (h.left) return {amt: money(h.balance, h), word: 'left'};
  if (h.balance > 0) return {amt: money(h.balance, h), word: 'to give'};
  if (h.balance < 0)
    return {amt: money(-h.balance, h), word: 'more than your share'};
  return {amt: '', word: 'All given'};
}
/**
 * Give, in words, the part of a Home head that is yours.
 *
 * @param h - The Home head.
 * @returns The words: when you left, "Your share", or your percent.
 */
const yourPart = (h: Head) =>
  h.left
    ? leftWords(h.name, h.left)
    : h.part === null
      ? 'Your share'
      : `Your ${pct(h.part ?? NaN)}`;
/**
 * Tell when you left a household, or when a member removed you.
 *
 * @param name - The name of the household.
 * @param left - The time when you left, and if a member removed you.
 * @returns The words.
 */
const leftWords = (name: string, left: {at: string; removed: boolean}) =>
  `You ${left.removed ? 'were removed from' : 'left'} ${name} on ${isoDay(left.at.slice(0, 10))}`;

/**
 * Show the row of a Home head on the Budget screen.
 *
 * @param h - The Home head.
 * @returns The row.
 */
const homeRow = (h: Head) => {
  const x = homeFigure(h);
  return html`<a class="bhead" href="/budget/${h.id}"><span class="what">${h.name}</span>
    <span class="amt">${x.amt}<small>${x.amt ? ' ' : ''}${x.word}</small></span>
    <span class="kind">${yourPart(h)}</span></a>`;
};

/**
 * Calculate the figure of a budget head (build.md, Months).
 *
 * The figure has the amount, the word "left", "saved" or "over", the amount
 * that it is of, and its bar.
 *
 * @param h - The budget head.
 * @returns The figure. The bar is a percent.
 * @throws `Malformed` if a field of the budget head has an incorrect type.
 */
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
 * Give the amount that the figure of a budget head is of.
 *
 * This is the amount of a target, or the amount that the head gets each time.
 *
 * @param h - The budget head.
 * @returns The amount, in the currency of the head.
 * @throws `Malformed` if a field of the budget head has an incorrect type.
 */
const headOf = (h: Head): number =>
  h.kind === 'target'
    ? (h.month?.target ?? readers.num(h.target, 'target'))
    : readers.num(h.amount, 'amount');

/**
 * Show the row of a budget head on the Budget screen.
 *
 * A laptop shows "left of ₹8,000.00" above the line of the head. A phone
 * shows "left" above "of ₹8,000.00".
 *
 * @param h - The budget head.
 * @param next - The next month, as `YYYY-MM`.
 * @returns The row.
 */
const headRow = (h: Head, next: string) => {
  if (h.kind === HOME_KIND) return homeRow(h);
  const x = figure(h);
  const of = `of ${money(x.of, h)}`;
  const phone = spentEarly(h)
    ? `${money(h.month.put, h)} ${of} added`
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

/**
 * Show the page of a budget head.
 *
 * @param app - The app.
 * @returns The page.
 * @throws Malformed if a field has an incorrect type.
 */
export function headPage(app: App): TemplateResult {
  const b = budgetOf(app);
  if (!b) return html`${error(app.error)}`;
  const id = app.path.split('/')[2];
  const h = b.heads.find(x => x.id === id);
  if (!h)
    return html`<h1 class="title">Not in Budget</h1><p class="lede">This budget head is not in ${wsName(app.workspace)} any more. <a class="link" href="/budget">Budget</a></p>`;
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
  // Put each entry in its month. An entry with a date before the first
  // month of the head counts in that first month (build.md, Months).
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
  /**
   * Tell how near a long-term head is to its amount, as a percent, for
   * example "40% there".
   *
   * @param n - The money that the head has.
   * @returns The words.
   */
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
          ? html`<p class="help">${money(h.month.put, h)} of ${money(of, h)} added, ${there(h.month.put)}.</p>`
          : html`<p class="help">Of ${money(of, h)}, ${there(h.balance)}.</p>`
    }${ahead}`;
  /**
   * Show one month on the page of the head.
   *
   * The month shows the money carried over, the money given, the sums, and
   * the entries of each day.
   *
   * @param m - The month.
   * @param i - The index of the month. The first month has no money carried
   *   over.
   * @returns The month.
   */
  const lines = (
    m: Month,
    i: number
  ) => html`<p class="sub-h">${monthWord(m.name)}</p><div class="group">
      ${i ? html`<div class="kv"><span>Carried over from ${monthWord(months[i - 1].name)}</span><span class="amt ${m.carried < 0 ? 'over' : ''}">${signed(m.carried, h)}</span></div>` : nothing}
      <div class="kv"><span>Given for ${monthWord(m.name)}</span><span class="amt">${money(m.given, h)}</span></div>
      ${sums(m)}</div>
    ${days(byMonth.get(m.start) ?? [])}`;
  /**
   * Show the moves, the spends and the refunds of a month.
   *
   * @param m - The month, or the totals of a year.
   * @returns The rows.
   */
  const sums = (
    m: Pick<Month, 'movedIn' | 'movedOut' | 'spent' | 'refunded'>
  ) => html`${m.movedIn ? html`<div class="kv"><span>Moved in</span><span class="amt">${money(m.movedIn, h)}</span></div>` : nothing}
    ${m.movedOut ? html`<div class="kv"><span>Moved out</span><span class="amt">${money(m.movedOut, h)}</span></div>` : nothing}
    <div class="kv"><span>Spent</span><span class="amt">${money(m.spent, h)}</span></div>
    ${m.refunded ? html`<div class="kv"><span>Refunded</span><span class="amt in">+${money(m.refunded, h)}</span></div>` : nothing}`;
  /**
   * Show entries below their days.
   *
   * @param list - The entries.
   * @returns The entries, under a heading for each day.
   * @throws Malformed if a field has an incorrect type.
   */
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
  // The year of a yearly head: 12 months from its first month, until this
  // month.
  const now = months.findIndex(m => m.start === h.month.start);
  const year =
    h.kind === 'yearly' ? months.slice(now - (now % 12), now + 1) : [];
  /**
   * Add one value of all the months of the year.
   *
   * @param k - The value.
   * @returns The total.
   */
  const total = (k: 'given' | 'movedIn' | 'movedOut' | 'spent' | 'refunded') =>
    year.reduce((n, m) => n + m[k], 0);
  const yearView = year.length
    ? html`<p class="sub-h">${monthWord(year[0].name)} to ${monthWord(addMonths(year[0].name, 11))}</p>
    <div class="group"><div class="kv"><span>Given</span><span class="amt">${money(total('given'), h)}</span></div>
      ${sums({movedIn: total('movedIn'), movedOut: total('movedOut'), spent: total('spent'), refunded: total('refunded')})}</div>`
    : nothing;
  const list = [...months.entries()].toReversed().map(([i, m]) => lines(m, i));
  if (!h.used) {
    return html`${top}${heldIn(app, h)}${list}<p class="help">It has no entries, so you can change or delete it.</p>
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

/**
 * Tell where a budget head that stops goes (step 5, part 2).
 *
 * Example: "Merged into Groceries in January: ₹1,250.00".
 *
 * @param h - The budget head.
 * @param s - How the head stops.
 * @returns The words.
 */
function stoppedWords(h: Head, s: NonNullable<Head['stop']>): string {
  const when = monthWord(s.name);
  /**
   * Give the amount that went into a head, if the stop started.
   *
   * @param x - The head that gets the money.
   * @returns ": " and the amount, or "" if the stop did not start.
   */
  const n = (x: {n: number}) => (s.started ? `: ${money(x.n, h)}` : '');
  if (s.how === 'close')
    return h.stopped ? `Closed from ${when}` : `Closes from ${when}`;
  const to = s.into.map(x => `${x.name ?? 'a head'}${n(x)}`).join(', ');
  return `${h.stopped ? (s.how === 'merge' ? 'Merged' : 'Split') : s.how === 'merge' ? 'Merges' : 'Splits'} into ${to} from ${when}`;
}

/**
 * Show the sheet that changes the name of a budget head.
 *
 * Any earner can change the name of a used head. The change occurs
 * immediately (17a, and 4a in the checklist).
 *
 * @param app - The app.
 * @param h - The budget head.
 */
function renameSheet(app: App, h: Head): void {
  const v = {name: h.name};
  /**
   * Send the new name from the form to the engine.
   *
   * @param ev - The `submit` event of the form.
   */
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
        v.name = readers.fieldValue(e.target);
      }}></label></div>
      <p class="help">Its entries and months keep it, under its new name.</p>${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Save</button></div></form>`
  );
}

/**
 * Show the page of your Home head.
 *
 * The page shows your share of each budget head of the household this month,
 * and the money that you handed over. The page stays after you leave, with
 * its history. A user cannot delete it (6d).
 *
 * @param app - The app.
 * @param h - The Home head.
 * @param entries - The entries of the head.
 * @returns The page.
 */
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
        ? html`<p class="sub-h">Handed to the household</p><div class="list">${handed.map(
            e => html`<div class="entry"><span class="ico neutral"><ib-icon name=${e.kind === 'spend' ? 'cart' : 'swap'}></ib-icon></span>
      <span><span class="what">${copyTitle({...e, moved: e.moved})}</span><span class="meta">${e.moved < 0 ? 'From' : 'Into'} ${e.accountName ?? 'an account'}, ${isoDay(readers.str(e.date, 'date'))}</span></span>
      <span class="amt ${e.moved > 0 ? 'in' : ''}">${e.moved > 0 ? '+' : ''}${money(Math.abs(e.moved), h)}</span></div>`
          )}</div>`
        : nothing
    }
    ${error(app.error)}`;
}

/**
 * Show one entry on the page of a budget head.
 *
 * @param app - The app.
 * @param h - The unit of the head.
 * @param e - The entry.
 * @returns The row. It is a button that opens the entry, if the user can
 *   open it.
 */
export function headEntryRow(app: App, h: Unit, e: HeadEntry): TemplateResult {
  const into = e.moved > 0;
  const note = optStr(e.note, 'note');
  // The name of a head that stopped into this head (3a, PR 2).
  const was = e.wasHead ? ` (was ${e.wasHead})` : '';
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
  /**
   * Open the sheet of the entry.
   *
   * @returns `undefined`.
   * @throws Malformed if a field has an incorrect type.
   */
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

// --- add a budget head -------------------------------------------------------
// Ask for the month's day first, then for the ratio of Home. Ask for each one
// time only (build.md, Months and Home's ratio).

/**
 * Start to add a budget head.
 *
 * First, ask for the main currency, the month's day, and the ratio of a
 * household, if they are not set.
 *
 * @param app - The app.
 * @param main - The main currency. If there is no main currency, ask for it
 *   first. The cause: a head in a different currency also tells its value in
 *   the main currency.
 */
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

/**
 * Ignore the error `already_set`, and throw all other errors again.
 *
 * It is possible that a different earner set the value a short time before.
 * Then the work is done.
 *
 * @param e - The error.
 * @throws The error, if its code is not `already_set`.
 */
const unlessSet = (e: unknown) => {
  if (!readers.isRec(e) || e.code !== 'already_set') throw e;
};

/**
 * Give the months that do not have a given day of the month.
 *
 * In these months, a month that starts on that day starts on their last day.
 *
 * @param d - The day of the month.
 * @returns These months, in words.
 */
const without = (d: number) =>
  d === 31
    ? '30 April, and 28 or 29 February'
    : d === 30
      ? '28 or 29 February'
      : '28 February';

/**
 * Show the sheet that sets the month's day.
 *
 * @param app - The app.
 * @param then - The function to run after the day is set.
 */
function monthDaySheet(app: App, then: () => void): void {
  const v = {day: 1, other: false};
  const title = household(app)
    ? `When does ${wsName(app.workspace)}'s month start?`
    : 'When does your month start?';
  /**
   * Show the step that confirms the day.
   *
   * @returns `undefined`.
   */
  const confirm = () =>
    app.openSheet(
      () => html`<h2 class="title small">Start ${whose(app)} month on the ${ordinal(v.day)}?</h2>
    <p>Every budget head gets its money on the ${ordinal(v.day)}. An earner can change it later, from a future month, in the Budget's More.</p>
    ${offline(app, 'do this')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(form)}>Back</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          await call('setMonthDay', app.current, v.day).catch(unlessSet);
          then();
        })}>Start on the ${ordinal(v.day)}</button></div>`
    );
  /**
   * Show the form that selects the day.
   *
   * @returns The form.
   */
  const form = (): TemplateResult => html`<h2 class="title small">${title}</h2>
    <p class="help">Usually, this is the day that you get your salary. Each budget head gets its money on that day every month.</p>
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
          Math.max(1, Number(readers.fieldValue(e.target)) || 1)
        );
        app.requestUpdate();
      }}></label></div>
      ${v.day > 28 ? html`<p class="help">In months without a ${ordinal(v.day)}, it starts on the last day: ${without(v.day)}.</p>` : nothing}`
        : nothing
    }
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" @click=${confirm}>Start on the ${ordinal(v.day)}</button></div>`;
  app.openSheet(form);
}

/** The part of a ratio for one member, in hundredths of a percent. */
type Share = {member: string; part: number};

/**
 * Read the parts of the members, as the user typed them in percent.
 *
 * @param pcts - The percent for each member, as text.
 * @returns The parts, or null if a part is not more than zero, or if the
 *   parts do not add up to 100%.
 */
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
/**
 * Write a part in hundredths of a percent as a percent.
 *
 * @param part - The part, in hundredths of a percent.
 * @returns The percent as text, for example "12.5%".
 */
const pct = (part: number) =>
  `${(part / 100).toLocaleString('en-GB', {maximumFractionDigits: 2})}%`;

/** A current member of the household. */
type Member = Result<'members'>[number];

/**
 * Get the members of the open workspace.
 *
 * `members()` gives only the current members.
 *
 * @param app - The app.
 * @returns The members.
 */
const membersOf = (app: App): Promise<Member[]> => call('members', app.current);

/**
 * Give the name of a member, as the form for the ratio shows it.
 *
 * @param m - The member.
 * @returns "You", the name of the member, or "A member".
 */
const memberLabel = (m: Member) => (m.me ? 'You' : (m.name ?? 'A member'));

/**
 * Show the sheet that sets the ratio of Home.
 *
 * @param app - The app.
 * @param then - The function to run after the ratio is set.
 */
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
  /**
   * Show the form for the ratio.
   *
   * @returns The form.
   */
  const form =
    (): TemplateResult => html`<h2 class="title small">How ${home} shares its budget heads</h2>
    <div class="group">${members.map(
      m => html`<label class="field"><span>${label(m)}</span><span class="line"><input inputmode="decimal" .value=${v.pcts[m.userId]}
      @input=${(e: Event) => {
        v.pcts[m.userId] = readers.fieldValue(e.target);
      }}><span class="dim">%</span></span></label>`
    )}</div>
    <p class="help">The total must be 100%. Each head can have its own ratio when you add it.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" @click=${() => {
      if (!parts(v.pcts)) {
        app.error = 'The total of the shares must be 100%';
        app.requestUpdate();
        return;
      }
      app.openSheet(confirm);
    }}>Save the ratio</button></div>`;
  /**
   * Show the step that confirms the ratio.
   *
   * @returns The step.
   */
  const confirm = (): TemplateResult => {
    const shares = parts(v.pcts)!;
    const said = shares
      .map(
        s =>
          `${label(members.find(m => m.userId === s.member)!)} ${pct(s.part)}`
      )
      .join(', ');
    return html`<h2 class="title small">Save this ratio?</h2><p>${said}. After this, you make changes in a draft.</p>
      ${offline(app, 'do this')}${error(app.error)}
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

// --- income (build.md, Income) -----------------------------------------------
// This is for your own books only. The check of Home comes with the shares of
// its members.

/**
 * Show the income check for your own books.
 *
 * @param app - The app.
 * @param b - The budget.
 * @param earner - `true` if the user is an earner.
 * @returns The check. If there is no income data, a panel that sets the
 *   expected income for an earner, or `nothing` for others.
 */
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
  return html`<div class="panel sum">${left < 0 ? html`<p class="ok-line over">Budget heads get ${money(-left, c)} more than you expect</p>` : html`<p class="ok-line">Your income is sufficient</p>`}
    <div class="eq"><span>Expected income</span><span class="amt">${money(m.expected, c)}</span><span>Given to budget heads</span><span class="amt">${money(m.given, c)}</span>
      <span class="total">Leftover</span><span class="amt total ${left < 0 ? 'over' : ''}">${signed(left, c)}</span></div>
    <p class="help">${m.days.length ? `Income until now: ${money(m.cameIn, c)}, on ${daysWord(m.days)}.` : 'No income this month until now.'}</p></div>`;
}

/**
 * Show the checks of Home (7c, 12, 13).
 *
 * First, the income check of Home. In this check, the shares of the members
 * are the expected income. The money that they handed over is the income that
 * came in.
 * Then, the share of each member this month, and the money that the member
 * handed over. This includes the money that carries from earlier months.
 *
 * @param app - The app.
 * @param b - The budget.
 * @param homeMonth - The month of Home, with the lines of its members.
 * @returns The checks.
 */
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
  /** The line of a member in the check of Home. */
  type Line = (typeof members)[number];
  const total = members.reduce((n, x) => n + x.share, 0);
  /**
   * Give the name of a member, or "You" for this user.
   *
   * @param x - The line of the member.
   * @returns "You", the name of the member, or "A member".
   */
  const who = (x: Line) => (x.me ? 'You' : (x.name ?? 'A member'));
  /**
   * Give the part of a member, as a percent of all the shares.
   *
   * @param x - The line of the member.
   * @returns The percent and ", ", or "" if the total is zero.
   */
  const part = (x: Line) =>
    total ? `${pct(Math.round((SHARES * x.share) / total))}, ` : '';
  /**
   * Give the second line for a member.
   *
   * The line has the part, the share, and the money that carries from before.
   *
   * @param x - The line of the member.
   * @returns The line.
   */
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
          ? `You are ${money(-x.toGo, c)} ahead.`
          : `${who(x)} is ${money(-x.toGo, c)} ahead.`
    );
  const m = i?.month;
  const left = m ? m.expected - m.given : 0;
  return html`${
    m
      ? html`<div class="panel sum">${left < 0 ? html`<p class="ok-line over">Budget heads get ${money(-left, c)} more than members' shares</p>` : html`<p class="ok-line">${home}'s income is sufficient</p>`}
      <div class="eq"><span>Expected from members</span><span class="amt">${money(m.expected, c)}</span><span>Given to budget heads</span><span class="amt">${money(m.given, c)}</span>
        <span class="total">Leftover</span><span class="amt total ${left < 0 ? 'over' : ''}">${signed(left, c)}</span></div>
      <p class="help">${m.days.length ? `Income until now: ${money(m.cameIn, c)}, on ${daysWord(m.days)}.` : 'No income this month until now.'}</p></div>`
      : nothing
  }
    ${
      members.length
        ? html`<p class="sub-h">Handed to ${home} this month</p><div class="group">${members.map(
            x => html`<div class="kv member"><span>${who(x)}${x.left ? ` (left ${home})` : ''}
        <span class="meta">${line(x)}</span></span><span class="amt">${money(x.handed, c)}</span></div>`
          )}</div>
      <p class="help">${said.length ? said.join(' ') : 'Everyone gave their share.'}</p>`
        : nothing
    }`;
}

/**
 * Show the sheet that sets the expected income.
 *
 * A user sets it one time, with a step that confirms it, from this month.
 * If there is no main currency, the sheet asks for it first.
 *
 * @param app - The app.
 * @param b - The budget.
 * @param main - The main currency. A caller gives it when the main currency
 *   was set a short time before.
 */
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
  if (!month) return; // the income check shows only in a month
  const c = {currency: main, minor: minorUnits(main)};
  const v = {amount: ''};
  const name = monthWord(month.name);
  /**
   * Show the step that confirms the expected income.
   *
   * @param units - The amount, in minor units.
   * @returns The step.
   */
  const confirm = (
    units: number
  ): TemplateResult => html`<h2 class="title small">Expect ${money(units, c)} each month?</h2>
    <p>Your income check uses it from ${name}. After this, you make changes in a draft.</p>
    ${offline(app, 'do this')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(form)}>Back</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          await call('setExpected', app.current, month.start, units).catch(
            unlessSet
          );
          app.closeSheet();
        })}>Save expected income</button></div>`;
  /**
   * Go to the step that confirms the amount, if the amount is correct.
   *
   * If the amount is not correct, show an error.
   *
   * @param ev - The `submit` event of the form.
   */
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
  /**
   * Show the form for the expected income.
   *
   * @returns The form.
   */
  const form =
    (): TemplateResult => html`<h2 class="title small">Your expected income</h2>
    <form @submit=${next} novalidate>
      <label class="amount-field"><span class="cur">${currencySymbol(main)}</span><input class="amt-big" inputmode="decimal" aria-label="Expected income" .value=${v.amount}
        @input=${(e: Event) => {
          v.amount = readers.fieldValue(e.target);
        }} placeholder="0.00" autofocus></label>
      <p class="help">From ${name}</p>
      <p class="help">Used for the income check: what you expect, less what budget heads get, is your leftover.</p>
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill">Save expected income</button></div>
    </form>`;
  app.openSheet(form);
}

/**
 * Show the sheet that asks which account holds each leftover.
 *
 * There is one leftover for each month that ended. The oldest month is first.
 * "Save" stays disabled until each month has an account.
 *
 * @param app - The app.
 * @param i - The income data of the budget.
 */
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
  /**
   * Show the accounts as chips, for the leftover of one month.
   *
   * @param m - The month.
   * @returns The chips.
   */
  const chips = (m: (typeof months)[number]) =>
    html`<div class="chips" role="radiogroup" aria-label=${`${monthWord(m.name)}'s leftover`}>${accounts.map(
      a => html`<label>
    <input type="radio" name="left-${m.start}" .checked=${picked[m.start] === a.id} @change=${() => {
      picked[m.start] = a.id;
      app.requestUpdate();
    }}><span>${a.name}</span></label>`
    )}</div>`;
  /**
   * Send the account for each leftover to the engine.
   *
   * @returns `true` if the step worked, or `false` if not.
   */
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
  [false, 'What was added'],
];

/**
 * Show the form that adds or edits a budget head.
 *
 * @param app - The app.
 * @param h - The budget head to edit, or undefined for a new head.
 * @param main - The main currency.
 * @throws Malformed if a field has an incorrect type.
 */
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
  /** The fields of the head form that the user types. */
  type Typed = 'name' | 'amount' | 'every' | 'target' | 'by' | 'amountMain';
  /**
   * Make an input handler that keeps the value of one field.
   *
   * The handler also shows the form again.
   *
   * @param k - The field.
   * @returns The input handler.
   * @throws Malformed if the target of the event is not a form field.
   */
  const set = (k: Typed) => (e: Event) => {
    v[k] = readers.fieldValue(e.target);
    app.requestUpdate();
  };
  const groups = b.groups;
  const day = b.monthDay ?? 1;
  // A target must end in this month or in a subsequent month.
  const first = monthName(monthStart(localDay(), day), day);
  /**
   * Give the name of a member, or "You" for this user.
   *
   * @param id - The member, as hex.
   * @returns "You", the name of the member, or "A member".
   */
  const label = (id: string) =>
    id === meHex(app)
      ? 'You'
      : (members.find(m => m.userId === id)?.name ?? 'A member');
  /**
   * Add or change the budget head from the form.
   *
   * @param ev - The `submit` event of the form.
   */
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const name = v.name.trim();
      if (!name) throw new Error('Name the budget head');
      if (Array.from(name).length > NAME_MAX)
        throw new Error(`Keep the name to ${NAME_MAX} characters`);
      if (!v.group) throw new Error('Pick a group');
      const minor = h?.minor ?? minorUnits(v.currency);
      /**
       * Read an amount in the minor units of the head.
       *
       * @param s - The amount, as text.
       * @returns The amount in minor units, or null if it is not a number.
       */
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
        // The amount in the main currency also, for the income check.
        const n = parseAmount(v.amountMain, minorUnits(main));
        if (!n || n <= 0)
          throw new Error(`Add its amount in ${currencyName(main, true)}`);
        fields.amount_main = n;
      }
      if (v.own) {
        const shares = parts(v.pcts);
        if (!shares) throw new Error('The total of the shares must be 100%');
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
  /**
   * Show the form.
   *
   * @returns The form.
   */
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
    // The target as the user typed it, for the help line.
    const goal =
      typed && typed > 0 ? formatAmount(typed, cur.currency, cur.minor) : '';
    /**
     * Show a field for an amount.
     *
     * @param k - The field.
     * @param labelText - The label.
     * @returns The field.
     */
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
                    ? `If you spend from it, it saves that again, so it holds ${goal} by ${monthOf(v.by)}.`
                    : `If you spend from it, that is not a problem. It stops when it gets ${goal}.`
                }</p>`
          }`
            : nothing
        }
        ${
          v.kind === 'target' && month
            ? html`<p class="help">${formatAmount(month, cur.currency, cur.minor)} a month for now. tallybound calculates it again each month from the amount that it must save.</p>`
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
                v.pcts[id] = readers.fieldValue(e.target);
                app.requestUpdate();
              }}><span class="dim">%</span></span></label>`
                )}</div>
            <p class="help">Only for this head. The total must be 100%.</p>`
              : html`<div class="split">${(cut => ratio.map(s => html`<div>${label(s.member)}, ${pct(s.part)}<span class="amt">${formatAmount(cut.get(s.member) ?? 0, cur.currency, cur.minor)}</span></div>`))(split(month, ratio))}</div>
            <p class="help">From ${wsName(app.workspace)}'s ratio. <button type="button" class="link" @click=${() => {
              v.own = true;
              app.requestUpdate();
            }}>Change for this head</button></p>`
          }`
            : nothing
        }
        ${offline(app, 'change budget heads')}${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online}>${h ? 'Save changes' : 'Add budget head'}</button></div>
        ${h ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() => deleteHeadSheet(app, h, render)}>Delete budget head</button></p>` : nothing}
      </form>`;
  };
  app.openSheet(render);
}

/**
 * Show the sheet that deletes a budget head.
 *
 * @param app - The app.
 * @param h - The budget head.
 * @param back - The sheet to go back to, if there is one.
 */
function deleteHeadSheet(app: App, h: Head, back?: () => TemplateResult): void {
  app.openSheet(
    () => html`<h2 class="title small">Delete this budget head?</h2>
    <p>Nothing is recorded against it, so nothing else changes. The Log keeps a row that shows who deleted it.</p>
    ${offline(app, 'change budget heads')}${error(app.error)}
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

/**
 * Show the sheet that selects a group.
 *
 * @param app - The app.
 * @param b - The budget: its groups.
 * @param picked - The selected group.
 * @param done - The function to run with the group that the user selects.
 */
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

/** A group, as its sheet edits it. */
type GroupIn = {id: string; name: string; colour?: unknown; heads: unknown[]};
/** A new group, with its values. */
type NewGroup = {id: string; name: string; colour: string};

/**
 * Show the sheet that adds or edits a group: "Edit group" (design.md).
 *
 * A group has a name and one of the colors. New groups start with the
 * neutral color. A user can delete a group only while it is empty.
 *
 * @param app - The app.
 * @param g - The group to edit, or undefined for a new group.
 * @param made - The function to run with the new group, if there is one.
 */
function groupSheet(app: App, g?: GroupIn, made?: (g: NewGroup) => void): void {
  const v = {
    name: g?.name ?? '',
    colour: optStr(g?.colour, 'colour') ?? 'neutral',
  };
  /**
   * Show the form.
   *
   * @returns The form.
   */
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
        v.name = readers.fieldValue(e.target);
      }} required autofocus></label></div>
      <h3 class="sub-h">Color</h3>
      <div class="swatches groups" role="radiogroup" aria-label="Group color">${GROUPS.map(
        ([id, name]) =>
          html`<label class="sw g-${id}" title=${name}><input type="radio" name="group-colour" aria-label=${id === 'neutral' ? 'Neutral, the default' : name}
          .checked=${v.colour === id} @change=${() => {
            v.colour = id;
            app.requestUpdate();
          }}><i></i></label>`
      )}</div>
      <p class="small-note">${GROUPS.find(([id]) => id === v.colour)![1]}. The first circle is neutral, the default for new groups.</p>
      ${offline(app, 'change groups')}${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy || !app.online}>Save</button></div>
      ${
        g && !g.heads.length
          ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() =>
              app.openSheet(
                () => html`<h2 class="title small">Delete this group?</h2>
        <p>It has no budget heads, so nothing else changes.</p>${offline(app, 'change groups')}${error(app.error)}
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

/**
 * A spend or a refund to edit or confirm, as the screens give it. The code
 * reads its fields where it uses them.
 */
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

/**
 * An account that a spend can come from, or that a refund can go into. It is
 * your account, or the account of a member that Home can use.
 */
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
 * Read the value of the input or the select that an event came from.
 *
 * @param target - The target of the event.
 * @returns The value.
 * @throws Malformed if the target is not a form field.
 */
const fieldValue = (target: EventTarget | null): string =>
  target instanceof HTMLSelectElement
    ? target.value
    : readers.fieldValue(target);

/**
 * Show the form that adds or edits a spend or a refund.
 *
 * @param app - The app.
 * @param type - `spend` or `refund`.
 * @param e - The entry to edit, or undefined for a new entry.
 * @param preset - The values to start with: an account, a budget head, the
 *   ID of a waiting entry to confirm, and that entry.
 * @throws Malformed if a field has an incorrect type.
 */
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
  // An account of a member that Home can use counts as the account of that
  // member, handed over (version 9). The form shows it by its label, for
  // example "Partner's Credit card".
  const members: SpendAccount[] = theirs.map(a => ({...a, name: a.label}));
  const mine: SpendAccount[] = own;
  const open = [
    ...mine.filter(a => !a.closed && !LOAN_TYPES.includes(a.type ?? '')),
    ...members.filter(a => !a.closed),
  ]; // loans wait for EMIs (14b)
  // The heads of your last spends and refunds, from all devices (16a).
  const recent = b.recent;
  const accounts = new Map([...mine, ...members].map(a => [a.id, a]));
  const heads = new Map(
    b.heads
      .filter(h => h.kind !== HOME_KIND || h.id === e?.head)
      .map(h => [h.id, h])
  ); // not your Home head, which is your share
  const spend = type === 'spend';
  /**
   * Give the words for the owner of an account.
   *
   * @param a - The account.
   * @returns Three forms of the words for the owner.
   */
  const whoseWords = (a: SpendAccount) =>
    a.mine
      ? ['Your own account', 'yours', 'you']
      : [
          `${a.ownerName ?? 'A member'}'s own account`,
          `${a.ownerName ?? 'theirs'}'s`,
          a.ownerName ?? 'they',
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
          // An imported spend can have no head. Then "Save" asks for a head.
          head: optStr(e.head, 'head') ?? '',
          date: readers.str(e.date, 'date'),
          note: optStr(e.note, 'note') ?? '',
          amountHead: e.amount_head
            ? typedAmount(
                readers.num(e.amount_head, 'amount_head'),
                heads.get(optStr(e.head, 'head') ?? '') ?? {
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
  /**
   * Find if the form must ask for the amount in the main currency.
   *
   * This is version 24 (15b). For an account that is not in the main currency,
   * the form asks for the amount in the main currency also. If the head is in
   * the main currency, the amount of the head gives it.
   *
   * @param a - The account, if there is one.
   * @param h - The budget head, if there is one.
   * @returns `true` if the form must ask.
   */
  const askMain = (a?: SpendAccount, h?: Head) =>
    !!(a && h && main && needsMain(a.currency, main) && h.currency !== main);
  // A waiting occurrence, to change before a user confirms it (5a).
  const p = preset?.entry;
  const pAccount = p && accounts.get(readers.str(p.account, 'account'));
  if (p && pAccount) {
    const pHead = heads.get(optStr(p.head, 'head') ?? '');
    Object.assign(v, {
      amount: typedAmount(readers.num(p.amount, 'amount'), pAccount),
      account: readers.str(p.account, 'account'),
      head: optStr(p.head, 'head') ?? '',
      date: readers.str(p.date, 'date'),
      note: optStr(p.note, 'note') ?? '',
      amountHead:
        p.amount_head && pHead
          ? typedAmount(readers.num(p.amount_head, 'amount_head'), pHead)
          : '',
    });
  }
  const rep = newRepeat();
  /** The fields of the spend form that the user types or selects. */
  type Typed =
    | 'amount'
    | 'account'
    | 'date'
    | 'note'
    | 'amountHead'
    | 'amountMain';
  /**
   * Make an input handler that keeps the value of one field.
   *
   * The handler also shows the form again.
   *
   * @param k - The field.
   * @returns The input handler.
   */
  const set = (k: Typed) => (ev: Event) => {
    v[k] = fieldValue(ev.target);
    app.requestUpdate();
  };
  const words = spend ? 'spend' : 'refund';
  const me = meHex(app);
  /**
   * Add or change the spend or the refund from the form.
   *
   * @param ev - The `submit` event of the form.
   */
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
        // The form asks for it for a new entry. It also asks for it if the
        // account, the head or the head amount of an entry changes. Entries
        // that do not change can stay without it.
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
  /**
   * Show the form.
   *
   * @returns The form.
   * @throws Malformed if a field has an incorrect type.
   */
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
        ${askMain(a, h) ? html`<p class="help">The ${a!.type === 'card' ? 'card' : 'account'} is not in ${currencyName(main!, true)}. Thus, tallybound also asks for its amount in ${currencyName(main!, true)}, for the totals.</p>` : nothing}
        ${two ? html`<p class="help">The ${a.type === 'card' ? 'card' : 'account'} and the budget head are in different currencies, so tallybound asks for both amounts.</p>` : nothing}
        ${
          a?.member
            ? html`<p class="help">${
                spend
                  ? `${whoseWords(a)[0]}, so this counts as ${whoseWords(a)[1]}: handed to ${wsName(app.workspace)}.`
                  : `${whoseWords(a)[0]}, so tallybound subtracts it from what ${whoseWords(a)[2]} handed to ${wsName(app.workspace)}.`
              }</p>`
            : nothing
        }
        ${by ? html`<p class="small-note">${by}</p>` : nothing}
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy}>${e ? 'Save changes' : `Save ${words}`}</button></div>
        ${app.online ? nothing : html`<p class="small-note">Saved on this ${deviceWord()}. It syncs when you are online again.</p>`}
        ${
          e && may(app, type, 'delete')
            ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() =>
                app.openSheet(
                  () => html`<h2 class="title small">Delete this ${words}?</h2>
          <p>Its account and its budget head change back. The Log keeps a row that shows who deleted it.</p>${error(app.error)}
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

/**
 * Show the sheet that selects a budget head.
 *
 * It shows all the budget heads by group, with the money that each head has
 * left. It does not show the Home heads.
 *
 * @param app - The app.
 * @param b - The budget: its groups.
 * @param done - The function to run with the head that the user selects.
 * @param back - The function to run when the user goes back.
 */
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

// --- moves -------------------------------------------------------------------
// A move goes between two heads, or to or from the money that is not given to
// a head. A user cannot change a move. The user deletes it and makes it again.

/**
 * A move between budget heads, to show. The code reads its fields where it
 * uses them.
 */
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

/**
 * Show a move, or the form that adds a move.
 *
 * @param app - The app.
 * @param m - The move to show, or undefined for a new move.
 * @param into - The budget head to move money into, if there is one.
 * @throws Malformed if a field has an incorrect type.
 */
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
  /**
   * Find if the form must ask for the amount in the main currency.
   *
   * This is for a move to or from the money that is not given. For this move,
   * a head in a different currency also asks for the amount in the main
   * currency (build.md, Income).
   *
   * @param h - The unit of the head, if there is one.
   * @returns `true` if the form must ask.
   */
  const needMain = (h?: Unit) =>
    !!(h && needsMain(h.currency, main) && !(v.from && v.to));
  /** The fields of the move form that the user types or selects. */
  type Typed = 'amount' | 'from' | 'to' | 'date' | 'note' | 'amountMain';
  /**
   * Make an input handler that keeps the value of one field.
   *
   * The handler also shows the form again.
   *
   * @param k - The field.
   * @returns The input handler.
   */
  const set = (k: Typed) => (ev: Event) => {
    v[k] = fieldValue(ev.target);
    app.requestUpdate();
  };
  /**
   * Show the options for a select of budget heads, by group.
   *
   * @param picked - The selected head, or "" for the money that is not given.
   * @returns The options.
   */
  const options = (picked: string) =>
    html`<option value="" ?selected=${!picked}>${NOT_GIVEN}</option>${b.groups.map(
      g => html`<optgroup label=${g.name}>
    ${g.heads.map(h => html`<option value=${h.id} ?selected=${h.id === picked}>${h.name}</option>`)}</optgroup>`
    )}`;
  /**
   * Add the move from the form.
   *
   * @param ev - The `submit` event of the form.
   */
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
        ${app.online ? nothing : html`<p class="help">You are offline. You must have a connection to add a move. Add it when you are back.</p>`}${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online}>Move money</button></div>
      </form>`;
  });
}

/**
 * Show a move, with a button that deletes it if the user can delete moves.
 *
 * @param app - The app.
 * @param m - The move.
 * @param h - The unit of the head, or undefined.
 */
function moveView(app: App, m: MoveIn, h: Unit | undefined): void {
  const me = meHex(app);
  const note = optStr(m.note, 'note');
  /**
   * Show the move.
   *
   * @returns The view.
   * @throws Malformed if a field has an incorrect type.
   */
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
      <p>tallybound moves the money to where it came from. The Log keeps a row that shows who deleted it.</p>${offline(app, 'delete a move')}${error(app.error)}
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

// --- the ratio question (6a, 6b, 6c, 11) -------------------------------------
// When a member joins or leaves, earners set the shares from the next month.

/**
 * Show the ratio question.
 *
 * First, the question asks for the ratio of Home, if it does not include all
 * the members now. Then it asks for each head that has its own shares. Each
 * answer starts from the same month.
 * There is no "Later". Until a member answers, the previous ratio stays.
 * The engine gets all the answers together, at the last step.
 *
 * @param app - The app.
 * @param b - The budget.
 * @param home - The data of Home in the budget.
 * @param ask - The question.
 * @returns The question.
 */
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
        // The members now, with a member who joined a short time before
        // (review A.18).
        r.ids = list.map(x => x.userId);
        app.requestUpdate();
      },
      () => {}
    );
  }
  const q = asked.ratio;
  /**
   * Give the name of a member.
   *
   * @param id - The member, or null.
   * @returns The name, "You" for this user, or "A member".
   */
  const label = (id: string | null) =>
    q.names[id ?? ''] ?? (id === meHex(app) ? 'You' : 'A member');
  // Until the members of today load, use the members of the month. Add the
  // members who joined, and remove the members who left. Thus, the inputs do
  // not change.
  const members =
    q.ids ??
    [
      ...new Set([
        ...home.month.members.filter(x => !x.left).map(x => x.member),
        ...ask.joined,
      ]),
    ].filter(m => !ask.left.includes(m));
  const ratioNeeded = ask.joined.length > 0 || ask.left.length > 0;
  /**
   * One step of the question: the ratio of Home, or the own shares of a head.
   * `was` holds the shares until then.
   */
  type Step =
    | {kind: 'ratio'; was: Array<{member: string | null; part: number}>}
    | ((typeof ask.heads)[number] & {kind: 'head'; was: Share[]});
  const steps: Step[] = [
    ...(ratioNeeded ? [{kind: 'ratio' as const, was: ask.until}] : []),
    ...ask.heads.map(h => ({kind: 'head' as const, ...h, was: h.shares})),
  ];
  const step = steps[q.step];
  const even = Math.floor(SHARES / Math.max(1, members.length));
  /**
   * Give the values that a step starts with.
   *
   * Each step starts at the new ratio after the user types it, or at an equal
   * part for each member.
   *
   * @returns The percent for each member, as text.
   */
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
  /**
   * Tell the shares until the change, in words.
   *
   * @param list - The shares.
   * @returns The words.
   */
  const until = (list: Array<{member: string | null; part: number}>) => {
    const said = list.map(s => `${label(s.member)} ${pct(s.part)}`);
    return said.length > 1
      ? `${said.slice(0, -1).join(', ')} and ${said.at(-1)}`
      : (said[0] ?? '');
  };
  /**
   * Give the names of members, with "and" between them.
   *
   * @param ids - The members.
   * @returns The names.
   */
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
  /**
   * Keep the answer of this step, then go to the next step.
   *
   * At the last step, send all the answers to the engine.
   *
   * @returns `true` if the step worked, or `false` if not.
   */
  const next = () =>
    app.run(async () => {
      const shares = parts(q.pcts ?? {});
      if (!shares) throw new Error('The total of the shares must be 100%');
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
    <p>${step.kind === 'ratio' ? `How should ${name}'s budget heads be shared from ${from}?` : `From ${from}. The ratio for ${name} is in the fields. If ${step.name} is different, change it.`}</p>
    <div class="group">${members.map(
      id => html`<label class="field"><span>${label(id)}</span><span class="line"><input inputmode="decimal" .value=${q.pcts?.[id] ?? ''}
      @input=${(e: Event) => {
        if (q.pcts) q.pcts[id] = readers.fieldValue(e.target);
      }}><span class="dim">%</span></span></label>`
    )}</div>
    <p class="help">${step.kind === 'ratio' ? 'The total must be 100%. ' : ''}It goes into the draft for ${from}, to make live there. Until then, ${until(step.was)}.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill" ?disabled=${app.busy} @click=${next}>Add to ${from}'s draft</button></div>
    <p class="foot-links">${signedInAs(app)}</p></div>`;
}

// --- a target's question: reached, or its month passed short (build.md, Targets' choices) ------------------------------

/**
 * The state of the ratio question: the names of the members, the members now,
 * the step, its answers, and the typed text.
 */
type RatioAsk = {
  key: string;
  names: Record<string, string>;
  ids?: string[];
  step: number;
  answers: Share[][];
  pcts?: Record<string, string>;
};
/** The form of a target: raise it or give it more time, with the typed text. */
type TargetForm = {kind: string; target: string; by: string};
/** The question that the app asks before all other items, and its data. */
type Asked = {
  ws?: string;
  key?: string;
  id?: string;
  b?: BudgetData;
  form?: TargetForm | null;
  ratio?: RatioAsk;
};
const asked: Asked = {};
/**
 * Find if a question shows now, but do not get or show it.
 *
 * The keyboard uses this on each key (review C.2.9).
 *
 * @param app - The app.
 * @returns `true` if a question shows.
 */
export const asking = (app: App): boolean =>
  asked.ws === app.current &&
  asked.key === `${app.current}:${app.generation}` &&
  may(app, 'head', 'update') &&
  !!(asked.b?.home?.ask || asked.b?.waiting.length);

/**
 * Show the question that waits for an earner in this workspace.
 *
 * The ratio question comes first, if there is one. If not, the oldest waiting
 * question of a target shows. The question shows on all screens, before all
 * other items. The app does not ask a user who cannot change budget heads.
 * Their Budget shows "Waiting for a choice".
 *
 * @param app - The app.
 * @returns The question. Null before the data loads, if the user cannot change
 *   budget heads, or if there is no question.
 */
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
        // A sync keeps an open form. A new question does not.
        if (id !== asked.id) Object.assign(asked, {id, form: null});
        Object.assign(asked, {b, ws});
        app.requestUpdate();
      },
      () => {}
    );
  }
  const b = asked.b;
  if (asked.ws !== ws || !b) return null;
  // The ratio question comes before a target question, which waits after it.
  if (b.home?.ask) return ratioQuestion(app, b, b.home, b.home.ask);
  const w = b.waiting[0];
  if (!w) return null;
  const h = b.heads.find(x => x.id === w.head)!;
  const [target, by, has] = [
    money(w.target ?? 0, h),
    monthOf(w.by ?? ''),
    money(w.carried, h),
  ];
  const next = monthWord(b.month?.next ?? w.name);
  /**
   * Send the answer for the target to the engine.
   *
   * @param c - The choice, and its values.
   * @returns `true` if the step worked, or `false` if not.
   */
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
  /**
   * Show one item in the list of choices.
   *
   * @param icon - The name of the icon.
   * @param what - The label.
   * @param meta - The line below the label.
   * @param go - The function to run when the user clicks the item.
   * @returns The button.
   */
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
                'Stop until something is spent',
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
  /**
   * Open the form for a choice.
   *
   * @param kind - The choice: `raise` or `more_time`.
   */
  const form = (kind: string) => {
    asked.form = {kind, target: '', by: ''};
    app.requestUpdate();
  };
  const f = asked.form;
  // The last target and month, which the rules compare with a new target and
  // month. These are the values of the head, after all the answers until now.
  const last = targetNow({target: h.target, by: h.by, choices: h.choices});
  const after = addMonths(last.by, 1);
  /**
   * Check the form, then send the answer.
   *
   * @param ev - The `submit` event of the form.
   */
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
  /**
   * Make an input handler that keeps the value of one field.
   *
   * @param k - The field.
   * @returns The input handler.
   * @throws Malformed if the target of the event is not a form field.
   */
  const set = (k: 'target' | 'by') => (e: Event) => {
    if (f) f[k] = readers.fieldValue(e.target);
  };
  const title =
    w.ask === 'short'
      ? `${h.name} did not get to ${target} by ${by}`
      : `${h.name} got to ${target}`;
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
        <p class="help">Your answer goes into the draft for ${next}, and counts after that draft becomes live. ${monthWord(w.name)} gets nothing more.</p>${error(app.error)}`
    }
    <p class="foot-links">${signedInAs(app)}</p></div>`;
}
