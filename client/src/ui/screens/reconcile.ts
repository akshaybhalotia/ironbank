// Reconciling an account (build.md, Step 2): type what the bank says on a day, tick the entries the statement shows,
// see how far apart they are and the likely cause, then save it once they agree, or record a correction. Earners only;
// needs a connection. Ticks are kept on this device until it balances (asked: 1a).
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../ironbank.ts';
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

/** An account, as the engine lists it. */
type Account = Result<'accounts'>[number];
/** What a reconcile starts from: entries since it last balanced, and what changed since. */
type ReconcileView = Result<'reconcileView'>;
/** Something changed since the account last balanced. */
type Changed = ReconcileView['changed'][number];
/** The reconcile screen's own state: what the bank says, the ticks, and once saved, what it balanced at. */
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
/** An account, as far as its amounts go. */
type Priced = {name: string; currency: string; minor: number};

const accountId = (app: App) => app.path.split('/')[2];

/**
 * The entries since it last balanced, each with its date read.
 *
 * @param rec - The reconcile's view.
 * @returns The entries.
 */
const datedEntries = (rec: ReconcileView) =>
  rec.entries.map(e => ({...e, date: readers.str(e.date, 'date')}));
/** An entry since it last balanced, with its date read. */
type Dated = ReturnType<typeof datedEntries>[number];

/**
 * When a change was made, for a sentence: "today", "on 7 Dec".
 *
 * @param c - The change.
 * @returns The words, or "" when it isn't known.
 */
const when = (c: {at: number | null}): string =>
  c.at
    ? dayLabel(c.at)
        .replace(/^(Today|Yesterday)$/, d => d.toLowerCase())
        .replace(/^(\d)/, 'on $1')
    : '';
/**
 * An amount in a sentence.
 *
 * @param s - The amount, in words.
 * @returns It, marked as an amount.
 */
const amt = (s: string): TemplateResult => html`<span class="amt">${s}</span>`;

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
    const here = new Set(rec.entries.map(e => e.id)); // a ticked entry deleted or moved off since drops out
    for (const id of v.ticks) if (!here.has(id)) v.ticks.delete(id);
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

export function reconcile(app: App): TemplateResult {
  // Opened by its address, past the button only roles that may see; told once the workspace is known.
  if (app.workspace && !may(app, 'reconcile'))
    return html`<a class="back" href="/books"><ib-icon name="back"></ib-icon>Books</a>
    <h1 class="title">Reconcile</h1><p class="lede">Your role can't reconcile accounts.</p>`;
  const v = state(app);
  loadOnce(v, app, () => void load(app));
  const a = v.account;
  if (!v.rec || !a) return html`${error(app.error)}`;
  if (v.saved) return balanced(app, a, v.saved);
  const rec = v.rec;
  const list = datedEntries(rec);
  const owed = a.side === 'owed';
  const money = (units: number) =>
    formatAmount(owed ? -units : units, a.currency, a.minor);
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
  const keep = () =>
    void call('saveReconcileDraft', app.current, a.id, {
      date: v.date,
      bank: v.bank,
      ticks: [...v.ticks],
    });
  const set = (k: 'date' | 'bank') => (e: Event) => {
    v[k] = readers.elementOf(e.target, HTMLInputElement).value;
    keep();
    app.requestUpdate();
  };
  const toggle = (id: string) => {
    if (v.ticks.has(id)) v.ticks.delete(id);
    else v.ticks.add(id);
    keep();
    app.requestUpdate();
  };
  const since = rec.first
    ? `Started ${isoDay(rec.since)}`
    : `Balanced ${isoDay(rec.since)}`;
  const row = (
    e: Dated,
    muted = false
  ) => html`<label class="check tickrow ${muted ? 'muted' : ''}"><input type="checkbox" .checked=${v.ticks.has(e.id)} @change=${() => toggle(e.id)}><i></i>
    <span>${entryTitle(e)} <span class="dim">${isoDay(e.date)}</span></span><span class="amt ${e.moved > 0 && !owed ? 'in' : ''}">${signed(e.moved)}</span></label>`;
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
      <label for="rec-date">${a.type === 'loan_taken' ? 'The lender says you owe, on' : a.type === 'loan_given' ? `${lentTo ? `${lentTo} owes` : "What's owed to"} you, on` : owed ? 'The bank says you owe, on' : 'The bank says, on'} <input id="rec-date" type="date" .value=${v.date} min=${rec.since} @input=${set('date')}></label>
      <input class="amt amt-in" inputmode="decimal" aria-label="What the bank says" placeholder=${formatAmount(0, a.currency, a.minor)} .value=${v.bank} @input=${set('bank')}>
      <span>${since}, plus ticked</span><span class="amt">${money(rec.base + entries.filter(e => e.ticked).reduce((s, e) => s + e.moved, 0))}</span>
      <b>Apart</b><b class="amt ${diff ? 'over' : ''}">${diff === null ? '' : formatAmount(Math.abs(diff), a.currency, a.minor)}</b>
    </div>
    ${rec.changed.length ? changedPanel(app, a, rec, diff, money, signed) : nothing}
    ${corrections.map(
      c => html`<div class="cause"><b>Includes a correction</b><p><span class="amt ${c.amount > 0 && !owed ? 'in' : ''}">${signed(c.amount)}</span> on ${isoDay(c.date)}, when the cause wasn't found. If it's turned up, delete the correction and tick the real entry.</p>
      <button class="link" @click=${() => deleteCorrection(app, a, c)}>Delete the correction</button></div>`
    )}
    ${cause ? causePanel(app, cause, list, signed, () => toggle(cause.entry.id)) : nothing}
    ${upTo.length ? html`<p class="sub-h">${rec.first ? `Since it started on ${isoDay(rec.since)}` : `Since it balanced on ${isoDay(rec.since)}`}</p><div class="list">${upTo.map(e => row(e))}</div>` : nothing}
    ${after.length ? html`<p class="sub-h">After the statement</p><div class="list">${after.map(e => row(e, true))}</div>` : nothing}
    <p class="help" role="status">${countLine(upTo.length, ticked, diff, rec, a)}${diff ? html` <button class="link" @click=${() => correctionSheet(app, a, diff, bank!, v)}>Can't find it? Record a correction</button>` : nothing}</p>
    ${offline(app, 'Reconciling needs')}
    ${error(app.error)}
    ${diff === 0 ? html`<button class="pill wide" ?disabled=${app.busy || !app.online} @click=${save}>Save as balanced</button>` : nothing}`;
}

// What changed since it last balanced, named so a mistaken edit isn't covered with a correction.
function changedPanel(
  app: App,
  a: Account,
  rec: ReconcileView,
  diff: number | null,
  money: (n: number) => string,
  signed: (n: number) => string
): TemplateResult {
  const me = meHex(app);
  const who = (c: Changed) =>
    html`${c.by === me ? 'you' : (c.byName ?? 'someone')}${c.by !== me && c.byIsUsername ? html` <span class="tag">Username</span>` : nothing}`;
  const changes = rec.changed;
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
    ${exact ? html`<p>${inBase === 1 ? "That's exactly the difference: if the bank still shows the old amount, change it back." : "Together, they're exactly the difference: if the bank still shows the old amounts, change them back."}</p>` : nothing}</div>`;
}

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

// One likely cause, with its one action.
function causePanel(
  app: App,
  c: Cause,
  list: Dated[],
  signed: (n: number) => string,
  toggle: () => void
): TemplateResult {
  const e = list.find(x => x.id === c.entry.id)!;
  const what = `${entryTitle(e)}, ${signed(e.moved)},`;
  const open = () => void entrySheet(app, e.type, e);
  const editable = e.type !== 'correction';
  const actions: Record<Cause['kind'], [string, string, () => void]> = {
    after: [
      `${what} is dated ${isoDay(e.date)}, after the statement. It's exactly the difference: if the bank already shows it, change its date.`,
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
      `${what} is exactly the difference. If the bank doesn't show it, untick it.`,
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

// For a difference nobody can find: an entry of its own, dated the statement's day. Recorded and ticked together with
// the reconcile it balances, so leaving can't strand one.
function correctionSheet(
  app: App,
  a: Account,
  diff: number,
  bank: number,
  v: State
): void {
  const amount = formatAmount(Math.abs(diff), a.currency, a.minor);
  const more = diff > 0; // the bank shows more money held (or, on a card or loan, less owed) than ironbank counts
  const owed = a.side === 'owed';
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
    ? `${a.name} owes ${amount} ${more ? 'less' : 'more'} than ironbank counts, and the cause wasn't found. A correction ${more ? 'takes' : 'adds'} ${amount} ${more ? "off what's owed" : "to what's owed"}, dated ${isoDay(v.date)}, so the account balances.`
    : `${a.name} has ${amount} ${more ? 'more' : 'less'} than ironbank counts, and the cause wasn't found. A correction ${more ? 'adds' : 'takes'} ${amount} ${more ? 'as money in' : 'out'}, dated ${isoDay(v.date)}, so the account balances.`;
  app.openSheet(
    () => html`<h2 class="title small">Record a correction of ${amount}?</h2>
    <p>${line}</p>
    <p class="dim">It shows in the Log as a correction and isn't counted as spend. If you find the cause later, delete it and reconcile again.</p>
    ${offline(app, 'Reconciling needs')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep looking</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${record}>Record correction</button></div>`
  );
}

// From the account's page or the reconcile. The account goes back to being that much apart.
export function deleteCorrection(
  app: App,
  a: Priced,
  c: {id: string; amount: number}
): void {
  const remove = () =>
    app.run(async () => {
      await call('deleteEntry', app.current, 'correction', c.id);
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">Delete this correction?</h2>
    <p>${a.name} will be ${formatAmount(Math.abs(c.amount), a.currency, a.minor)} apart again. Reconcile it once you've found the cause.</p>
    ${offline(app, 'Reconciling needs')}
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${remove}>Delete correction</button></div>`
  );
}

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
      <div class="eq"><span>The bank says</span><span class="amt">${money}</span><span>ironbank says</span><span class="amt">${money}</span></div></div>
    <p>Next time, only entries after ${isoDay(s.date)} need ticking.</p>
    <p><a class="pill wide" href="/books/${a.id}">Back to ${a.name}</a></p></div>`;
}
