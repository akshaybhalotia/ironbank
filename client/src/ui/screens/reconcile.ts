// The screen that reconciles an account (build.md, Step 2).
// The user types the balance that the bank shows on a day.
// Then the user ticks the entries that the statement shows.
// The screen shows the difference and the "Likely cause".
// When the two balances agree, the user records that the account balances.
// Or the user records a correction.
// Only earners can reconcile. A connection is necessary for this screen.
// This device keeps the ticks until the account balances (asked: 1a).
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../tallybound.ts';
import {
  call,
  error,
  loadOnce,
  offline,
  screenState,
  sentence,
} from '../util.ts';
import {dayLabel, entryTitle, isoDay, owedSign, localDay} from '../words.ts';
import {may, meHex} from './entries.ts';
import {formatAmount, parseAmount, typedAmount} from '../../money.ts';
import {
  apart,
  likelyCause,
  type Cause,
  type Tickable,
} from '../../reconcile.ts';
import {entrySheet} from './entries.ts';
import * as readers from '../../check.ts';

/** An account, as the engine gives it in its list. */
type Account = Result<'accounts'>[number];
/**
 * The start data to reconcile an account.
 *
 * It holds the entries since the account last balanced and the changes since
 * then.
 */
type ReconcileView = Result<'reconcileView'>;
/** A change since the account last balanced. */
type Changed = ReconcileView['changed'][number];
/**
 * The state of the reconcile screen.
 *
 * It holds the balance that the bank shows and the ticks. After the user
 * records that the account balances, it also holds the date and the balance
 * at which the account balanced.
 */
type State = {
  account?: Account;
  rec?: ReconcileView;
  started?: boolean;
  date: string;
  bank: string;
  ticks: Set<string>;
  saved?: {date: string; bank: number};
  loaded?: number;
};
const state = screenState<State>(() => ({
  date: '',
  bank: '',
  ticks: new Set<string>(),
}));
/** An account, with only the fields that its amounts use. */
type Priced = {name: string; currency: string; minor: number};

/**
 * Get the identifier of the account from the path of the screen.
 *
 * @param app - The app.
 * @returns The identifier, which is the part of the path after `/books/`.
 */
const accountId = (app: App) => app.path.split('/')[2];

/**
 * Get the entries since the account last balanced, and read their dates.
 *
 * @param rec - The start data to reconcile the account.
 * @returns The entries, each with its date as text.
 */
const datedEntries = (rec: ReconcileView) =>
  rec.entries.map(e => ({...e, date: readers.str(e.date, 'date')}));
/** An entry since the account last balanced, with its date read. */
type Dated = ReturnType<typeof datedEntries>[number];

/**
 * Tell when a user made a change, in words for a sentence.
 *
 * Two examples are "today" and "on 7 Dec".
 *
 * @param c - The change.
 * @returns The words, or "" if the time is not known.
 */
const when = (c: {at: number | null}): string =>
  c.at
    ? dayLabel(c.at)
        .replace(/^(Today|Yesterday)$/, d => d.toLowerCase())
        .replace(/^(\d)/, 'on $1')
    : '';
/**
 * Mark an amount in a sentence.
 *
 * @param s - The amount, as text.
 * @returns The amount, marked as an amount.
 */
const amt = (s: string): TemplateResult => html`<span class="amt">${s}</span>`;

/**
 * Load the accounts and the start data, and start the state from the draft.
 *
 * The draft gives the date, the balance and the ticks only one time, at the
 * start. If a call fails, the page shows the error.
 *
 * @param app - The app.
 */
async function load(app: App): Promise<void> {
  const v = state(app);
  try {
    const [accounts, rec] = await Promise.all([
      call('accounts', app.current),
      call('reconcileView', app.current, accountId(app)),
    ]);
    v.account = accounts.find(a => a.id === accountId(app));
    v.rec = rec;
    if (!v.started) {
      v.started = true;
      const d = rec.draft ?? {};
      Object.assign(v, {
        date: d.date ?? localDay(),
        bank: d.bank ?? '',
        ticks: new Set<string>(d.ticks ?? []),
      });
    }
    // If a user removed a ticked entry, or moved it off, since then, remove
    // its tick.
    const here = new Set(rec.entries.map(e => e.id));
    for (const id of v.ticks) if (!here.has(id)) v.ticks.delete(id);
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

/**
 * Show the screen that reconciles the account in the path.
 *
 * @param app - The app.
 * @returns The screen.
 * @throws Malformed if a field has an incorrect type.
 */
export function reconcile(app: App): TemplateResult {
  // A user can open this screen by its address, without the button that only
  // some roles see. The screen tells the user only when the workspace is known.
  if (app.workspace && !may(app, 'reconcile'))
    return html`<a class="back" href="/books"><ib-icon name="back"></ib-icon>Books</a>
    <h1 class="title">Reconcile</h1><p class="lede">Your role cannot reconcile accounts.</p>`;
  const v = state(app);
  loadOnce(v, app, () => void load(app));
  const a = v.account;
  if (!v.rec || !a) return html`${error(app.error)}`;
  if (v.saved) return balanced(app, a, v.saved);
  const rec = v.rec;
  const list = datedEntries(rec);
  const owed = a.side === 'owed';
  /**
   * Format a number of units as an amount of the account.
   *
   * For an account that the user owes, the sign changes.
   *
   * @param units - The amount, in the minimum unit, signed as held.
   * @returns The amount, as text.
   */
  const money = (units: number) =>
    formatAmount(owed ? -units : units, a.currency, a.minor);
  /**
   * Format the value that an entry adds to the account, with "+" for money in.
   *
   * @param units - The amount, in the minimum unit.
   * @returns The amount without a minus sign, as text. It starts with "+" if
   *   the amount is more than 0 and the account is not one that the user owes.
   */
  const signed = (units: number) =>
    `${units > 0 && !owed ? '+' : ''}${formatAmount(Math.abs(units), a.currency, a.minor)}`;
  const typed = parseAmount(v.bank, a.minor);
  const bank = typed === null ? null : owed ? -typed : typed;
  const entries: Tickable[] = list.map(e => ({
    id: e.id,
    moved: e.moved,
    date: e.date,
    ticked: v.ticks.has(e.id),
  }));
  const diff = bank === null ? null : apart(bank, rec.base, entries);
  const cause = diff === null ? null : likelyCause(diff, entries, v.date);
  const upTo = list.filter(e => e.date <= v.date);
  const after = list.filter(e => e.date > v.date);
  const ticked = upTo.filter(e => v.ticks.has(e.id)).length;
  /** Keep the date, the balance and the ticks as the draft of the account. */
  const keep = () =>
    void call('saveReconcileDraft', app.current, a.id, {
      date: v.date,
      bank: v.bank,
      ticks: [...v.ticks],
    });
  /**
   * Make an event handler that keeps the value of a field.
   *
   * @param k - The field: "date" or "bank".
   * @returns The event handler.
   * @throws Malformed if the target of the event is not a form field.
   */
  const set = (k: 'date' | 'bank') => (e: Event) => {
    v[k] = readers.fieldValue(e.target);
    keep();
    app.requestUpdate();
  };
  /**
   * Tick an entry, or remove its tick if it has one.
   *
   * @param id - The identifier of the entry.
   */
  const toggle = (id: string) => {
    if (v.ticks.has(id)) v.ticks.delete(id);
    else v.ticks.add(id);
    keep();
    app.requestUpdate();
  };
  const since = rec.first
    ? `Started ${isoDay(rec.since)}`
    : `Balanced ${isoDay(rec.since)}`;
  /**
   * Show an entry as a row that the user can tick.
   *
   * @param e - The entry.
   * @param muted - If `true`, the row has the `muted` style.
   * @returns The row.
   */
  const row = (
    e: Dated,
    muted = false
  ) => html`<label class="check tickrow ${muted ? 'muted' : ''}"><input type="checkbox" .checked=${v.ticks.has(e.id)} @change=${() => toggle(e.id)}><i></i>
    <span>${entryTitle(e)} <span class="dim">${isoDay(e.date)}</span></span><span class="amt ${e.moved > 0 && !owed ? 'in' : ''}">${signed(e.moved)}</span></label>`;
  /**
   * Record that the account balances on the date.
   *
   * The balance must be a number. After the first time, the date must not be
   * before the day on which the account last balanced.
   *
   * @returns `true` if the step worked, or `false` if not.
   */
  const save = () =>
    app.run(async () => {
      if (bank === null)
        throw new Error(
          `Type the balance as a number, like ${typedAmount(19711200, a)}`
        );
      if (!rec.first && v.date < rec.since)
        throw new Error(
          `Pick a day from ${isoDay(rec.since)}, when it last balanced`
        );
      await call('saveReconcile', app.current, a.id, {
        date: v.date,
        balance: bank,
        ticked: [...v.ticks],
      });
      v.saved = {date: v.date, bank};
    });
  const corrections = a.corrections;
  const lentTo = readers.opt(readers.str)(a.lent_to, 'lent_to');
  return html`<a class="back" href="/books/${a.id}"><ib-icon name="back"></ib-icon>${a.name}</a>
    <h1 class="title">Reconcile</h1>
    <div class="rec-sum">
      <label for="rec-date">${a.type === 'loan_taken' ? 'The lender says you owe, on' : a.type === 'loan_given' ? `${lentTo ? `${lentTo} owes` : 'The amount owed to'} you, on` : owed ? 'The bank says you owe, on' : 'The bank says, on'} <input id="rec-date" type="date" .value=${v.date} min=${rec.since} @input=${set('date')}></label>
      <input class="amt amt-in" inputmode="decimal" aria-label="What the bank says" placeholder=${formatAmount(0, a.currency, a.minor)} .value=${v.bank} @input=${set('bank')}>
      <span>${since}, plus ticked</span><span class="amt">${money(rec.base + entries.filter(e => e.ticked).reduce((s, e) => s + e.moved, 0))}</span>
      <b>Apart</b><b class="amt ${diff ? 'over' : ''}">${diff === null ? '' : formatAmount(Math.abs(diff), a.currency, a.minor)}</b>
    </div>
    ${rec.changed.length ? changedPanel(app, a, rec, diff, money, signed) : nothing}
    ${corrections.map(
      c => html`<div class="cause"><b>Includes a correction</b><p><span class="amt ${c.amount > 0 && !owed ? 'in' : ''}">${signed(c.amount)}</span> on ${isoDay(c.date)}, when nobody found the cause. If you find it, delete the correction and tick the real entry.</p>
      <button class="link" @click=${() => deleteCorrection(app, a, c)}>Delete the correction</button></div>`
    )}
    ${cause ? causePanel(app, cause, list, signed, () => toggle(cause.entry.id)) : nothing}
    ${upTo.length ? html`<p class="sub-h">${rec.first ? `Since it started on ${isoDay(rec.since)}` : `Since it balanced on ${isoDay(rec.since)}`}</p><div class="list">${upTo.map(e => row(e))}</div>` : nothing}
    ${after.length ? html`<p class="sub-h">After the statement</p><div class="list">${after.map(e => row(e, true))}</div>` : nothing}
    <p class="help" role="status">${countLine(upTo.length, ticked, diff, rec, a)}${diff ? html` <button class="link" @click=${() => correctionSheet(app, a, diff, bank!, v)}>Cannot find it? Record a correction</button>` : nothing}</p>
    ${offline(app, 'reconcile')}
    ${error(app.error)}
    ${diff === 0 ? html`<button class="pill wide" ?disabled=${app.busy || !app.online} @click=${save}>Save as balanced</button>` : nothing}`;
}

/**
 * Show the changes since the account last balanced.
 *
 * The box names each change. Thus, a user does not cover an incorrect change
 * with a correction.
 *
 * @param app - The app.
 * @param a - The account.
 * @param rec - The start data to reconcile the account.
 * @param diff - The difference, or `null` if the balance is not a number.
 * @param money - The function that formats an amount of the account.
 * @param signed - The function that formats the value that an entry adds.
 * @returns The box.
 */
function changedPanel(
  app: App,
  a: Account,
  rec: ReconcileView,
  diff: number | null,
  money: (n: number) => string,
  signed: (n: number) => string
): TemplateResult {
  const me = meHex(app);
  /**
   * Name the user who made a change.
   *
   * @param c - The change.
   * @returns "you", the name of the user, or "someone" if the name is not
   *   known.
   */
  const who = (c: Changed) =>
    html`${c.by === me ? 'you' : (c.byName ?? 'someone')}${c.by !== me && c.byIsUsername ? html` <span class="tag">Username</span>` : nothing}`;
  const changes = rec.changed;
  /**
   * Tell about one change in a sentence.
   *
   * @param c - The change.
   * @returns The sentence.
   * @throws Malformed if a field has an incorrect type.
   */
  const line = (c: Changed) => {
    if (c.change === 'opening')
      return html`The starting balance was ${amt(money(c.was))} and is now ${amt(money(c.now))}: changed by ${who(c)} ${when(c)}.`;
    const date = readers.str(c.date, 'date');
    if (c.change === 'deleted')
      return html`${entryTitle(c)}, ${amt(signed(c.was))}, ${isoDay(date)}, was deleted by ${who(c)} ${when(c)}.`;
    if (c.change === 'added')
      return html`${entryTitle(c)}, ${amt(signed(c.now))}, dated ${isoDay(date)}, was added after it balanced, by ${who(c)} ${when(c)}.`;
    return html`${entryTitle(c)}, ${isoDay(date)}, was ${amt(signed(c.was))} and is now ${amt(signed(c.now))}: changed by ${who(c)} ${when(c)}.
      ${c.type !== 'correction' ? html`<button class="link" @click=${() => void entrySheet(app, c.type, c)}>Open it</button>` : nothing}`;
  };
  const inBase = changes.filter(c => c.change !== 'added').length;
  const exact =
    diff !== null && diff !== 0 && inBase > 0 && rec.changedTotal === -diff;
  return html`<div class="cause"><b>Changed since it balanced</b>${changes.map(c => html`<p>${line(c)}</p>`)}
    ${exact ? html`<p>${inBase === 1 ? 'That is exactly the difference. If the bank shows the old amount, change it back.' : 'Together, they are exactly the difference. If the bank shows the old amounts, change them back.'}</p>` : nothing}</div>`;
}

/**
 * Tell how many entries have a tick, and the difference.
 *
 * @param total - The number of entries up to the date.
 * @param ticked - The number of these entries that have a tick.
 * @param diff - The difference, or `null` if the balance is not a number.
 * @param rec - The start data: if this is the first time, and the start day.
 * @param a - The account.
 * @returns The line of text.
 */
function countLine(
  total: number,
  ticked: number,
  diff: number | null,
  rec: {first: boolean; since: string},
  a: Priced
): string {
  if (!total)
    return `No entries since it ${rec.first ? 'started' : 'balanced'} on ${isoDay(rec.since)}.`;
  const how =
    total === 1 && ticked === 1
      ? '1 ticked'
      : total === 2 && ticked === 2
        ? 'Both ticked'
        : ticked === total
          ? `All ${total} ticked`
          : `${ticked} of ${total} ticked`;
  if (diff === null) return `${how}.`;
  if (diff === 0) return `${how}. It balances.`;
  return `${how}, ${ticked === total ? 'still ' : ''}${formatAmount(Math.abs(diff), a.currency, a.minor)} apart.`;
}

/**
 * Show the "Likely cause" box, with one cause and its one step.
 *
 * @param app - The app.
 * @param c - The likely cause.
 * @param list - The entries since the account last balanced.
 * @param signed - The function that formats the value that an entry adds.
 * @param toggle - The function that ticks the entry of the cause, or removes
 *   its tick.
 * @returns The box.
 */
function causePanel(
  app: App,
  c: Cause,
  list: Dated[],
  signed: (n: number) => string,
  toggle: () => void
): TemplateResult {
  const e = list.find(x => x.id === c.entry.id)!;
  const what = `${entryTitle(e)}, ${signed(e.moved)},`;
  /** Open the entry of the cause. */
  const open = () => void entrySheet(app, e.type, e);
  const editable = e.type !== 'correction';
  const actions: Record<Cause['kind'], [string, string, () => void]> = {
    after: [
      `${what} is dated ${isoDay(e.date)}, after the statement. It is exactly the difference. If the bank shows it, change its date.`,
      'Change its date',
      open,
    ],
    duplicate: [
      `${what} is there twice on ${isoDay(e.date)}. If it happened once, delete one.`,
      'Open it',
      open,
    ],
    exact: [
      `${what} is exactly the difference. If the bank shows it, tick it.`,
      'Tick it',
      toggle,
    ],
    untick: [
      `${what} is exactly the difference. If the bank does not show it, untick it.`,
      'Untick it',
      toggle,
    ],
    half: [
      `${what} is half the difference: it may be the wrong way round.`,
      'Open it',
      open,
    ],
  };
  const [line, action, act] = actions[c.kind];
  return html`<div class="cause"><b>Likely cause</b><p>${line}</p>${act === toggle || editable ? html`<button class="link" @click=${act}>${action}</button>` : nothing}</div>`;
}

/**
 * Open the sheet that records a correction.
 *
 * A correction is for a difference that no person can find. It is one more
 * entry, with the date of the statement. The app records it, ticks it, and
 * records that the account balances, all together. Thus, if the user goes to a
 * different screen, a correction cannot stay without the
 * record that the account balances.
 *
 * @param app - The app.
 * @param a - The account.
 * @param diff - The difference.
 * @param bank - The balance that the bank shows, signed as held.
 * @param v - The state of the reconcile screen.
 */
function correctionSheet(
  app: App,
  a: Account,
  diff: number,
  bank: number,
  v: State
): void {
  const amount = formatAmount(Math.abs(diff), a.currency, a.minor);
  // If `true`, the bank shows more money held than Tallybound counts. On a card
  // or a loan, this is less money owed.
  const more = diff > 0;
  const owed = a.side === 'owed';
  /**
   * Record the correction, and record that the account balances.
   *
   * @returns `true` if the step worked, or `false` if not.
   */
  const record = () =>
    app.run(async () => {
      const id = await call('addEntry', app.current, 'correction', {
        account: a.id,
        amount: diff,
        date: v.date,
      });
      await call('saveReconcile', app.current, a.id, {
        date: v.date,
        balance: bank,
        ticked: [...v.ticks, id],
      });
      app.closeSheet();
      v.saved = {date: v.date, bank};
    });
  const line = owed
    ? `${a.name} owes ${amount} ${more ? 'less' : 'more'} than Tallybound counts, and nobody found the cause. A correction ${more ? 'takes' : 'adds'} ${amount} ${more ? 'from the amount owed' : 'to the amount owed'}, dated ${isoDay(v.date)}, so the account balances.`
    : `${a.name} has ${amount} ${more ? 'more' : 'less'} than Tallybound counts, and nobody found the cause. A correction ${more ? 'adds' : 'takes'} ${amount} ${more ? 'as money in' : 'out'}, dated ${isoDay(v.date)}, so the account balances.`;
  app.openSheet(
    () => html`<h2 class="title small">Record a correction of ${amount}?</h2>
    <p>${line}</p>
    <p class="dim">It shows in the Log as a correction, and Tallybound does not count it as spend. If you find the cause later, delete it and reconcile again.</p>
    ${offline(app, 'reconcile')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep looking</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${record}>Record correction</button></div>`
  );
}

/**
 * Open the sheet that removes a correction.
 *
 * The page of the account and the reconcile screen use this sheet. After the
 * step, the difference of the account is the amount of the correction again.
 *
 * @param app - The app.
 * @param a - The account.
 * @param c - The correction.
 */
export function deleteCorrection(
  app: App,
  a: Priced,
  c: {id: string; amount: number}
): void {
  /**
   * Remove the correction.
   *
   * @returns `true` if the step worked, or `false` if not.
   */
  const remove = () =>
    app.run(async () => {
      await call('deleteEntry', app.current, 'correction', c.id);
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">Delete this correction?</h2>
    <p>${a.name} will be ${formatAmount(Math.abs(c.amount), a.currency, a.minor)} apart again. When you find the cause, reconcile it.</p>
    ${offline(app, 'reconcile')}
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${remove}>Delete correction</button></div>`
  );
}

/**
 * Show the screen that tells the user that the account balances.
 *
 * @param app - The app.
 * @param a - The account.
 * @param s - The date and the balance at which the account balanced.
 * @returns The screen.
 */
function balanced(
  app: App,
  a: Account,
  s: {date: string; bank: number}
): TemplateResult {
  const money = formatAmount(owedSign(a) * s.bank, a.currency, a.minor);
  return html`<div class="empty">
    <ib-illustration name="scales"></ib-illustration>
    <div class="balanced"><span class="stamp">Balanced<small>${new Date(+s.date.slice(0, 4), +s.date.slice(5, 7) - 1, +s.date.slice(8, 10)).toLocaleDateString('en-GB', {day: 'numeric', month: 'short', year: 'numeric'})}</small></span>
      <h1 class="title">${a.name} balances</h1>
      <div class="eq"><span>The bank says</span><span class="amt">${money}</span><span>Tallybound says</span><span class="amt">${money}</span></div></div>
    <p>Next time, you tick only the entries after ${isoDay(s.date)}.</p>
    <p><a class="pill wide" href="/books/${a.id}">Back to ${a.name}</a></p></div>`;
}
