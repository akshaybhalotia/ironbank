// Books: a workspace's accounts by currency, held and owed apart, and each account's page. Adding, editing, closing,
// reopening and deleting one, picking a currency, and the workspace's main currency (build.md, Step 2).
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../ironbank.ts';
import type * as wire from '../../wire.ts';
import type {Sticker} from '../../stickers.ts';
import {
  call,
  changedFields,
  day,
  error,
  loadOnce,
  marked,
  offline,
  screenState,
  sentence,
} from '../util.ts';
import {loadStickers, sticker} from '../stickers.ts';
import {
  ACCOUNT_TYPES,
  copyHead,
  copyTitle,
  dayLabel,
  entryTitle,
  initial,
  isoDay,
  matchRank,
  movedTitle,
  owedSign,
  owes,
  reconcileStatus,
  toReconcile,
  localDay,
  typeIcon,
  typeLabel,
  wsName,
} from '../words.ts';
import {deleteCorrection} from './reconcile.ts';
import {addLabel, addList, entrySheet, may, mayAdd, meHex} from './entries.ts';
import {ordinal, spendSheet} from './budget.ts';
import {
  followOpening,
  fullDay,
  isLoan,
  type LoanDraft,
  loanDraft,
  loanFields,
  loanHead,
  loanMeta,
  loanOf,
  loanSave,
  openingFor,
  owedAt,
  termsSheet,
} from './loans.ts';
import {emiSheet} from './emis.ts';
import {rebase, reworkEmis} from '../../loan.ts';
import {
  currencies,
  currencyName,
  currencySymbol,
  formatAmount,
  minorUnits,
  parseAmount,
  regionCurrency,
  totals,
  typedAmount,
} from '../../money.ts';
import {NAME_MAX, TYPE_MAX} from '../../content.ts';
import {importSheet} from './imports.ts';
import {betweenMembers} from './debts.ts';
import * as readers from '../../check.ts';

/** An account, as the engine lists it. */
type Account = Result<'accounts'>[number];
/** An account in Books, with the sticker it shows. */
type Shown = Account & {sticker?: Sticker | null};
/** A member's account that Home can use. */
type MemberAccount = Result<'memberAccounts'>[number];
/** An entry on an account's page. */
type Entry = Result<'accountEntries'>[number];
/** A household a personal account may be shared with. */
type Sharing = Result<'sharing'>[number];
/** A budget head, as Books reads it for what an account holds. */
type Head = Result<'budget'>['heads'][number];
/** An account as its page's rows read it: one of Home's own, or a member's. */
type RowAccount = {
  id: string;
  name: string;
  currency: string;
  minor: number;
  closed: boolean;
  balancedSeq: number;
  side?: string;
  member?: unknown;
};
/** What the add and edit account sheet holds while it's open. */
type AccountForm = {
  type: string;
  own_type: string;
  owed: boolean;
  name: string;
  currency: string;
  amount: string;
  opened: string;
  lent_to: string;
  principal: string;
  first_emi: string;
  follows: boolean;
  amountTouched: boolean;
  entries: Entry[] | null | undefined;
  statement_day: string;
  due_day: string;
  naming: boolean;
};
/** A text field of the account sheet. */
type FormKey =
  | 'name'
  | 'own_type'
  | 'amount'
  | 'opened'
  | 'lent_to'
  | 'principal'
  | 'first_emi'
  | 'statement_day'
  | 'due_day';
/** Books' own state: the accounts and what's read with them, and an account page's entries and sharing. */
type State = {
  accounts?: Shown[];
  members?: MemberAccount[];
  budget?: Result<'budget'>;
  stickersOn?: boolean;
  debts?: Result<'debts'>;
  sharingFor?: string | null;
  sharing?: Sharing[];
  entriesFor?: string;
  entries?: Entry[];
  loaded?: number;
};
const state = screenState<State>(() => ({}));
const optStr = readers.opt(readers.str);
const optText = readers.opt(readers.nullable(readers.str));

/**
 * An entry's date.
 *
 * @param e - The entry.
 * @returns Its date.
 */
const dateOf = (e: Entry): string => readers.str(e.date, 'date');
/**
 * A field's value, from an input or a select.
 *
 * @param t - The event's target.
 * @returns What it holds.
 */
const valueOf = (t: EventTarget | null): string =>
  t instanceof HTMLSelectElement
    ? t.value
    : readers.elementOf(t, HTMLInputElement).value;
/**
 * An amount in a currency, with its sign.
 *
 * @param x - The currency.
 * @param n - The amount.
 * @returns The amount, in words.
 */
const amountIn = (x: {currency: string; minor: number}, n: number): string =>
  formatAmount(n, x.currency, x.minor);

async function load(app: App): Promise<void> {
  const v = state(app);
  try {
    const household = app.workspace?.kind === 'household';
    [v.accounts, v.members, v.budget] = await Promise.all([
      call('accounts', app.current),
      household ? call('memberAccounts', app.current) : [],
      call('budget', app.current, localDay()),
    ]);
    const stickers = await loadStickers(app);
    for (const a of v.accounts)
      a.sticker = stickers.loans[a.id] ? 'loan_paid_off' : null;
    v.stickersOn = stickers.on;
    if (household) v.debts = await call('debts', app.current); // Between members (step 4, part 2)
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

function accounts(app: App): Shown[] | undefined {
  const v = state(app);
  loadOnce(v, app, () => void load(app));
  return v.accounts;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const currencyLabel = (c: string) =>
  `${cap(currencyName(c))} (${currencySymbol(c)})`;
// What's owed shows as a positive amount.
const money = (
  a: {side?: string; balance: number; currency: string; minor: number},
  units: number = a.balance
) => formatAmount(owedSign(a) * units, a.currency, a.minor);

// Its type, then whether it last matched the bank: balanced on a day, changed since (in the accent), or not yet.
const status = (a: Account, never = 'Not reconciled yet') => {
  const s = reconcileStatus(a);
  return s === 'changed'
    ? html`. <span class="next-t">Changed since it balanced</span>`
    : s === 'balanced'
      ? `. Balanced ${isoDay(a.balancedOn ?? '')}`
      : never
        ? `. ${never}`
        : '';
};
const row = (
  a: Shown
) => html`<a class="entry" id="account-${a.id}" href="/books/${a.id}"><span class="ico neutral"><ib-icon name=${typeIcon(a)}></ib-icon></span>
  <span><span class="what">${a.name}${sticker(a.sticker, `books-${a.id}`)}</span><span class="meta">${isLoan(a) ? loanMeta(a) : typeLabel(a)}${cardDue(a)}${a.closed && a.closedAt ? `. Closed ${day(a.closedAt)}` : isLoan(a) || a.type === 'cash' ? status(a, '') : status(a)}</span></span>
  <span class="amt">${money(a)}</span></a>`;

// A card's due date while its statement is unpaid and not yet past (7a).
const cardDue = (a: Account) =>
  a.card?.left && a.card.due >= localDay()
    ? html`. <span class="next-t">Due ${isoDay(a.card.due)}</span>`
    : '';

// A member's account Home can use: whose, and no balance, since Home can't see one.
const stoppedLine = (app: App, m: MemberAccount) => {
  const home = wsName(app.workspace);
  return !m.stopped
    ? `${m.ownerName ?? 'Its owner'} isn't in ${home} any more`
    : `${m.mine ? 'You' : (m.ownerName ?? 'Its owner')} stopped letting ${home} use it`;
};
const memberRow = (
  app: App,
  m: MemberAccount
) => html`<a class="entry" href="/books/${m.id}"><span class="face ${m.mine ? 'me' : ''}">${initial(m.mine ? 'Y' : (m.ownerName ?? '?'))}</span>
  <span><span class="what">${m.label}</span><span class="meta">${m.closed ? stoppedLine(app, m) : `${wsName(app.workspace)} sees only what it records with it`}</span></span>
  <span class="amt dim">–</span></a>`;

export function books(app: App): TemplateResult {
  const all = accounts(app);
  if (!all) return html`${error(app.error)}`;
  const v = state(app);
  const members = v.members ?? [];
  const add = () => addList(app, () => startAdding(app));
  if (!all.length && !members.length) {
    return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">No accounts yet</h1><p>Accounts and their balances appear here.</p>
      ${may(app, 'account') ? html`<p><button class="pill" @click=${() => startAdding(app)}>Add an account</button></p>` : nothing}${error(app.error)}</div>
      ${betweenMembers(app, v.debts, !!v.stickersOn)}`; // debts need no accounts
  }
  const open = all.filter(a => !a.closed);
  const closed = all.filter(a => a.closed);
  const main = app.workspace?.currency;
  const order = (x: string, y: string) =>
    x === main
      ? -1
      : y === main
        ? 1
        : currencyName(x).localeCompare(currencyName(y));
  const shownCurrencies = [...new Set(open.map(a => a.currency))].toSorted(
    order
  );
  const sums = totals(open);
  return html`<div class="head-row"><div><h1 class="title">Books</h1><p class="lede">What ${wsName(app.workspace)} holds and owes</p></div>
      <span class="row-l">${may(app, 'import') && open.some(a => !isLoan(a)) ? html`<button class="pill quiet" @click=${() => void importSheet(app)}>Import</button>` : nothing}
      ${mayAdd(app) ? html`<button class="pill add" @click=${add}><ib-icon name="plus"></ib-icon>${addLabel(app)} <kbd>N</kbd></button>` : nothing}</span></div>
    ${reconcileLine(app, open)}
    ${sumBoxes(app, shownCurrencies)}${notMatching(app)}
    ${shownCurrencies.map(c => {
      const held = open.filter(a => a.currency === c && a.side === 'held');
      const owed = open.filter(a => a.currency === c && a.side === 'owed');
      const t = sums.get(c)!;
      return html`<h2 class="day">${cap(currencyName(c, true))}</h2>
        ${held.length ? html`<h3 class="sub-h">Held</h3><div class="list">${held.map(row)}</div>` : nothing}
        ${owed.length ? html`<h3 class="sub-h">Owed</h3><div class="list">${owed.map(row)}</div>` : nothing}
        <div class="totals"><span>Held</span><span class="amt">${formatAmount(t.held, c, t.minor)}</span><span>Owed</span><span class="amt">${formatAmount(t.owed, c, t.minor)}</span></div>`;
    })}
    ${
      members.some(m => !m.closed)
        ? html`<h3 class="sub-h">Members' accounts ${wsName(app.workspace)} can use</h3>
      <div class="list">${members.filter(m => !m.closed).map(m => memberRow(app, m))}</div>`
        : nothing
    }
    ${betweenMembers(app, v.debts, !!v.stickersOn)}
    ${closed.length || members.some(m => m.closed) ? html`<h2 class="day">Closed</h2><div class="list faded">${closed.map(row)}${members.filter(m => m.closed).map(m => memberRow(app, m))}</div>` : nothing}
    ${error(app.error)}
    ${mayAdd(app) ? html`<button class="pill fab" @click=${add}><ib-icon name="plus"></ib-icon>${addLabel(app)}</button>` : nothing}`;
}

// Whether the entries are right is what reconciling says (toReconcile); else the green line, with the stamp.
function reconcileLine(
  app: App,
  open: Account[]
): TemplateResult | typeof nothing {
  const r = toReconcile(open);
  if (!r) return nothing;
  const {left, last} = r;
  if (!left.length) {
    return html`<div class="panel sum"><p class="ok-line">Every account matches its statement</p><span class="stamp">Balanced<small>${fullDay(last)}</small></span></div>`;
  }
  const n = left.length === 1 ? '1 account' : `${left.length} accounts`;
  return may(app, 'reconcile')
    ? html`<div class="notice info"><i></i><p>${n} to reconcile.</p><button class="link" @click=${() => document.getElementById(`account-${left[0].id}`)?.scrollIntoView({block: 'center'})}>Show them</button></div>`
    : html`<div class="notice quiet"><i></i><p>${n} not reconciled yet.</p></div>`;
}

// Books' sum, per currency (build.md, Books): budget heads plus what's not yet given to one is what the accounts hold,
// counting each loan from the day it was added.
function sumBoxes(app: App, shown: string[]): TemplateResult | typeof nothing {
  const b = state(app).budget;
  if (!b) return nothing;
  const order = [...new Set([...shown, ...Object.keys(b.sums)])].filter(
    c => b.sums[c]
  );
  return html`${order.map(c => {
    const x = b.sums[c];
    const m = minorUnits(c);
    const amt = (units: number) =>
      `${units < 0 ? '−' : ''}${formatAmount(Math.abs(units), c, m)}`;
    const over = x.notYetGiven < 0;
    return html`<div class="panel sum">${order.length > 1 ? html`<h3>${cap(currencyName(c, true))}</h3>` : nothing}
      ${over ? html`<p class="ok-line over">Budget heads have more than your accounts</p>` : nothing}
      <div class="eq"><span>Budget heads</span><span class="amt">${amt(x.heads)}</span><span>Not yet given to a budget head</span><span class="amt ${over ? 'over' : ''}">${amt(x.notYetGiven)}</span>
        <span class="total">In your accounts</span><span class="amt total">${amt(x.inAccounts)}</span></div>
      ${over ? html`<p class="help">Budget heads were given ${amt(-x.notYetGiven)} more than your accounts hold. Income still to come may cover it, or move money back from a head.</p>` : nothing}
      ${x.loans ? html`<p class="help">Loans count from the day they were added.</p>` : nothing}</div>`;
  })}`;
}

// Long-term heads whose accounts hold more or less than they've saved (4b, 15a), for everyone who sees Books.
function notMatching(app: App): TemplateResult | typeof nothing {
  const heads = state(app).budget?.notMatching ?? [];
  if (!heads.length) return nothing;
  const gap = (x: (typeof heads)[number]) =>
    x.gap > 0
      ? `${amountIn(x, x.gap)} not moved yet`
      : `Its accounts hold ${amountIn(x, -x.gap)} more than it's saved`;
  const show = () =>
    app.openSheet(
      () => html`<h2 class="title small">Long-term money that doesn't match</h2>
    <div class="list">${heads.map(x => html`<a class="entry" href="/budget/${x.head}" @click=${() => app.closeSheet()}><span><span class="what">${x.name}</span><span class="meta">${gap(x)}</span></span><span></span></a>`)}</div>
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button></div>`
    );
  return html`<div class="notice info"><i></i><p>${heads.length === 1 ? "1 long-term head doesn't" : `${heads.length} long-term heads don't`} match ${heads.length === 1 ? 'its' : 'their'} accounts.</p><button class="link" @click=${show}>Show them</button></div>`;
}

// --- one account ---------------------------------------------------------------------------------------------------

export function account(app: App): TemplateResult {
  const all = accounts(app);
  if (!all) return html`${error(app.error)}`;
  const a = all.find(x => x.id === app.path.split('/')[2]);
  const v = state(app);
  const m = (v.members ?? []).find(x => x.id === app.path.split('/')[2]);
  if (!a && m) return memberPage(app, m);
  if (!a)
    return html`<h1 class="title">Not in Books</h1><p class="lede">This account isn't in ${wsName(app.workspace)} any more. <a class="link" href="/books">Books</a></p>`;
  const reopen = () => app.run(() => call('reopenAccount', app.current, a.id));
  const {entries, days} = entriesOf(app, a.id);
  const personal = app.workspace?.kind === 'personal';
  if (personal && v.sharingFor !== `${a.id}:${app.refreshes}`) {
    // set in the households, so after any refresh
    v.sharingFor = `${a.id}:${app.refreshes}`;
    void call('sharing', a.id).then(
      rows => {
        v.sharing = rows;
        app.requestUpdate();
      },
      () => {}
    );
  }
  const sharing = personal ? (v.sharing ?? []) : [];
  const using = sharing.filter(h => h.uses);
  const shareNote = using.length
    ? `. ${list(using.map(h => h.name ?? 'A household'))} can use it`
    : '';
  const adding = !a.closed && (may(app, 'transfer') || may(app, 'income'));
  const reconciling = !a.closed && may(app, 'reconcile');
  const ledeWas =
    a.closed && a.closedAt
      ? `. Closed ${day(a.closedAt)}`
      : reconcileStatus(a) === 'balanced'
        ? `. Last balanced ${isoDay(a.balancedOn ?? '')}`
        : status(a, '');
  const lede = shareNote ? html`${ledeWas}${shareNote}` : ledeWas;
  const corrections = a.corrections;
  const loan = isLoan(a);
  // A part-payment goes into a loan taken; money back comes out of a loan given.
  const partPayment =
    loan && !a.closed && may(app, 'transfer')
      ? () =>
          void entrySheet(
            app,
            'transfer',
            undefined,
            a,
            a.type === 'loan_taken'
          )
      : null;
  const recordEmi =
    loan && !a.closed && may(app, 'emi')
      ? (due?: string) => void emiSheet(app, a.id, {due})
      : null;
  return html`<a class="back" href="/books"><ib-icon name="back"></ib-icon>Books</a>
    <h1 class="title">${a.name}${sticker(a.sticker, `loan-${a.id}`)}</h1>
    ${
      loan
        ? loanHead(
            app,
            a,
            entries,
            lede,
            partPayment,
            reconciling
              ? html`<a class="${recordEmi ? 'link' : `pill ${partPayment ? 'quiet' : ''}`}" href="/books/${a.id}/reconcile">Reconcile</a>`
              : nothing,
            recordEmi
          )
        : html`<p class="lede">${typeLabel(a)}, in ${currencyName(a.currency, true)}${lede}</p>
    <p class="big-amt">${money(a)}</p>${a.card ? cardBlock(app, a, a.card) : nothing}`
    }
    ${corrections.map(
      c => html`<div class="cause"><b>Includes a correction</b><p><span class="amt ${c.amount > 0 && a.side !== 'owed' ? 'in' : ''}">${signedMoney(a, c.amount)}</span> on ${isoDay(c.date)}, when the cause wasn't found. If it turns up, delete the correction and reconcile again.</p>
      <button class="link" @click=${() => document.getElementById(`entry-${c.id}`)?.scrollIntoView({block: 'center'})}>See the correction</button></div>`
    )}
    ${
      !loan && (reconciling || adding)
        ? html`<p class="row-l">${reconciling ? html`<a class="pill" href="/books/${a.id}/reconcile">Reconcile</a>` : nothing}
      ${adding ? html`<button class="pill ${reconciling ? 'quiet' : ''}" @click=${() => addList(app, () => {}, a)}>Add</button>` : nothing}
      ${!a.closed && a.owner === undefined && may(app, 'import') ? html`<button class="link" @click=${() => void importSheet(app, a.id)}>Import</button>` : nothing}</p>`
        : nothing
    }
    ${a.closed && may(app, 'account', 'update') ? html`<p class="row-l"><button class="pill quiet" ?disabled=${app.busy || !app.online} @click=${reopen}>Reopen account</button></p>${offline(app, 'Accounts need')}` : nothing}
    ${[...days].map(([date, rows]) => html`<p class="day">${isoDay(date)}</p><div class="list">${rows.map(e => entryRow(app, a, e))}</div>`)}
    <p class="day">${isoDay(a.opened)}</p>
    <div class="list"><div class="entry"><span class="ico neutral"><ib-icon name=${typeIcon(a)}></ib-icon></span>
      <span><span class="what">Starting balance</span><span class="meta">Its history starts here</span></span><span class="amt">${money(a, a.opening)}</span></div></div>
    ${a.owner === undefined ? html`<p class="help"><a class="link" href="/history/account/${a.id}">Account history</a>: its renames, closing and reopening</p>` : nothing}
    ${using.filter(h => h.waiting).map(h => html`<p class="help">Waiting to sync ${h.name ?? 'a household'}</p>`)}
    ${
      may(app, 'account', 'update') && !a.closed
        ? html`<p class="foot-links"><button class="link" @click=${() => accountSheet(app, a)}>Edit account</button>
      <button class="link" @click=${() => void closeSheet(app, a, using)}>Close account</button>
      ${a.hasEntries || !may(app, 'account', 'delete') ? nothing : html`<button class="link danger" @click=${() => deleteSheet(app, a)}>Delete account</button>`}
      ${sharing.some(h => !h.uses) ? html`<button class="link" @click=${() => shareSheet(app, a, sharing)}>Let ${sharing.length === 1 ? (sharing[0].name ?? 'a household') : 'a household'} use it</button>` : nothing}
      ${using.map(h => html`<button class="link" @click=${() => stopSheet(app, a, h)}>Stop letting ${h.name ?? 'a household'} use it</button>`)}</p>`
        : nothing
    }
    ${error(app.error)}`;
}

// A card's statement (step 4, part 5): what was owed at it, what's been paid since and what's left (3a), the minimum typed
// from it (2b), when it's due, and "Pay it" (6a). Its earlier statements below, newest first.
function cardBlock(
  app: App,
  a: Account,
  c: NonNullable<Account['card']>
): TemplateResult {
  const cash = (n: number) => formatAmount(n, a.currency, a.minor);
  if (!c.statement)
    return html`<p class="help">Its first statement is on ${fullDay(c.next)}.</p>`;
  const today = localDay();
  const away = Math.round((Date.parse(c.due) - Date.parse(today)) / 86_400_000);
  const when =
    away === 0
      ? 'today'
      : away === 1
        ? 'tomorrow'
        : away > 1
          ? `in ${away} days`
          : 'passed';
  const paying = !a.closed && may(app, 'transfer');
  const typing = !a.closed && may(app, 'statement');
  return html`<div class="group card-due">
      <div class="field ro"><span>Statement, ${isoDay(c.statement)}</span><span class="amt">${c.owed ? cash(c.owed) : 'Nothing owed'}</span></div>
      ${c.minimum ? html`<div class="field ro"><span>Minimum due</span><span class="amt">${cash(c.minimum)}</span></div>` : nothing}
      ${c.owed ? html`<div class="field ro"><span>Due</span><span>${isoDay(c.due)}, ${when}</span></div>` : nothing}
      ${c.paid ? html`<div class="field ro"><span>${c.left ? `Paid since ${isoDay(c.statement)}` : 'Paid'}</span><span class="amt">${cash(c.paid)}${c.left ? html`; <b>${cash(c.left)}</b> left` : nothing}</span></div>` : nothing}
    </div>
    <p class="help">Next statement ${isoDay(c.next)}.</p>
    ${
      (c.left && paying) || typing
        ? html`<p class="row-l">${c.left && paying ? html`<button class="pill" @click=${() => void entrySheet(app, 'transfer', undefined, a, true, undefined, undefined, c.left)}>Pay it</button>` : nothing}
      ${typing ? html`<button class="link" @click=${() => minimumSheet(app, a, c.statement, c.minimum)}>${c.minimum ? 'Change the minimum due' : 'Add the minimum due'}</button>` : nothing}</p>`
        : nothing
    }
    ${
      c.earlier.length
        ? html`<p class="day">Earlier statements</p><div class="list">${c.earlier.map(
            s => html`<div class="entry">
      <span><span class="what">${isoDay(s.date)}</span><span class="meta">Due ${isoDay(s.due)}${s.minimum ? `, minimum ${cash(s.minimum)}` : ''}</span></span>
      <span class="amt">${s.owed ? cash(s.owed) : 'Nothing owed'}</span></div>`
          )}</div>`
        : nothing
    }`;
}

// The minimum due, typed from a statement once a month (2b); left blank, the page shows none.
function minimumSheet(
  app: App,
  a: Account,
  statement: string,
  minimum?: number
): void {
  const v = {amount: minimum ? typedAmount(minimum, a) : ''};
  const save = (e: SubmitEvent) => {
    e.preventDefault();
    void app.run(async () => {
      const units = v.amount.trim() ? parseAmount(v.amount, a.minor) : 0;
      if (units === null || units < 0)
        throw new Error(
          `Type the minimum as a number, like ${typedAmount(120000, a)}`
        );
      await call('setStatementMinimum', app.current, a.id, statement, units);
      app.closeSheet();
    });
  };
  app.openSheet(
    () => html`<h2 class="title small">Minimum due</h2>
    <form @submit=${save} novalidate>
      <div class="group"><label class="field"><span>Amount</span><input class="amt-in" inputmode="decimal" aria-label="Minimum due" .value=${v.amount}
        @input=${(e: Event) => (v.amount = readers.elementOf(e.target, HTMLInputElement).value)} placeholder=${formatAmount(0, a.currency, a.minor)} autofocus></label></div>
      <p class="help">From the statement of ${isoDay(statement)}. Left blank, the page shows none.</p>
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
        <button class="pill" ?disabled=${app.busy}>Save</button></div>
    </form>`
  );
}

// An account's entries, newest first by their own date, grouped by day.
function entriesOf(
  app: App,
  id: string
): {entries: Entry[]; days: Map<string, Entry[]>} {
  const v = state(app);
  if (v.entriesFor !== `${id}:${app.generation}`) {
    v.entriesFor = `${id}:${app.generation}`;
    void call('accountEntries', app.current, id).then(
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
  const entries = v.entries ?? [];
  const days = new Map<string, Entry[]>();
  for (const e of entries)
    days.set(dateOf(e), [...(days.get(dateOf(e)) ?? []), e]);
  return {entries, days};
}

const list = (names: string[]) =>
  new Intl.ListFormat('en-GB', {type: 'conjunction'}).format(names);

// A member's account, in Home: what Home recorded with it, and no balance, starting balance or reconcile (build.md, Step 2).
function memberPage(app: App, m: MemberAccount): TemplateResult {
  const {days} = entriesOf(app, m.id);
  const home = wsName(app.workspace);
  const a = {...m, name: m.label, side: 'held', balancedSeq: 0};
  return html`<a class="back" href="/books"><ib-icon name="back"></ib-icon>Books</a>
    <h1 class="title">${m.label}</h1>
    <p class="lede">${m.mine ? 'Yours' : `${m.ownerName ?? 'A member'}'s`}, in ${currencyName(m.currency, true)}. ${m.closed ? stoppedLine(app, m) : `${home} sees only what it records with it`}</p>
    ${!m.closed && may(app, 'transfer') ? html`<p class="row-l"><button class="pill" @click=${() => void entrySheet(app, 'transfer', undefined, a)}>Add</button></p>` : nothing}
    ${[...days].map(([date, rows]) => html`<p class="day">${isoDay(date)}</p><div class="list">${rows.map(e => entryRow(app, a, e))}</div>`)}
    <p class="help">${home} can record with it from ${fullDay(m.opened)}, when it starts.</p>
    ${error(app.error)}`;
}

// Letting a household use one of your personal accounts (build.md, Step 2): with more than one, the sheet asks which.
function shareSheet(app: App, a: Account, sharing: Sharing[]): void {
  const v = {pick: sharing.find(h => !h.uses)!.id};
  const share = () =>
    app.run(async () => {
      await call('shareAccount', v.pick, a.id);
      app.closeSheet();
      state(app).sharingFor = null;
    });
  app.openSheet(() => {
    const h = wsName(sharing.find(x => x.id === v.pick));
    return html`<h2 class="title small">${sharing.length > 1 ? `Let a household use ${a.name}?` : `Let ${h} use ${a.name}?`}</h2>
      ${
        sharing.length > 1
          ? html`<div class="group" role="radiogroup" aria-label="Household">${sharing.map(
              x => html`<label class="choice"><input type="radio" name="household"
        .checked=${v.pick === x.id} ?disabled=${x.uses} @change=${() => {
          v.pick = x.id;
          app.requestUpdate();
        }}><i></i><b>${wsName(x)}</b><small>${x.uses ? 'Can already use it' : "Can't use it yet"}</small></label>`
            )}</div>`
          : nothing
      }
      <div class="group">
        <div class="kvb"><b>${h} sees</b><span>Its name, currency and starting day, and what ${h} records with it</span></div>
        <div class="kvb"><b>${h} doesn't see</b><span>Its balance, or anything else in your books</span></div>
        <div class="kvb"><b>${h} can</b><span>Move money with it either way, like topping up a joint account or paying you back. Anyone in ${h} who records transfers can, spenders included. From step 3, pay spends from it too</span></div>
      </div>
      <p class="help">You can stop this any time. What ${h} already recorded stays.</p>
      ${offline(app, 'Accounts need')}${error(app.error)}
      <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
        <button class="pill" ?disabled=${app.busy || !app.online} @click=${share}>Let ${h} use it</button></div>`;
  });
}

function stopSheet(app: App, a: Account, h: Sharing): void {
  const name = h.name ?? 'the household';
  const stop = () =>
    app.run(async () => {
      await call('shareAccount', h.id, a.id, true);
      app.closeSheet();
      state(app).sharingFor = null;
    });
  app.openSheet(
    () => html`<h2 class="title small">Stop letting ${name} use ${a.name}?</h2>
    <p>${name} can't record anything new with it. What ${name} already recorded stays, in ${name} and in your books.</p>
    ${offline(app, 'Accounts need')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${stop}>Stop letting ${name} use it</button></div>`
  );
}

// Your copy of a household transfer, spend or refund with your account: it changes only there (7a).
function copySheet(app: App, a: RowAccount, e: Entry): void {
  const where = readers.str(e.where);
  const said = optStr(e.kind, 'kind') ?? 'transfer';
  const kind = said === 'spend' || said === 'refund' ? said : 'transfer';
  const household = readers.str(e.household, 'household');
  const home = app.workspaces.find(
    w => w.id === household && w.status === 'ok' && w.role
  );
  const can =
    !!home &&
    readers
      .listOf(home.scopes, readers.str)
      .some(x => x === '*' || x === `${kind}:update`);
  const go = () =>
    app.run(async () => {
      app.closeSheet();
      app.choose(household);
      app.go(`/books/${a.id}`);
      const it = can
        ? (await call('accountEntries', household, a.id)).find(
            r => r.id === e.entry
          )
        : null;
      if (it)
        void (kind === 'transfer'
          ? entrySheet(app, 'transfer', it)
          : spendSheet(app, kind, it));
    });
  const recorder =
    e.recorded_by === meHex(app)
      ? 'you'
      : (optText(e.recorded_by_name, 'recorded_by_name') ?? 'someone');
  const recorderCap = recorder === 'you' ? 'You' : recorder;
  const date = isoDay(dateOf(e));
  // A spend or refund (version 9): what the drawing says, and no Into/From rows, as there's no other account.
  if (kind !== 'transfer') {
    app.openSheet(
      () => html`<h2 class="title small">${copyTitle(e)}</h2>
    <p class="big-amt">${formatAmount(Math.abs(e.moved), a.currency, a.minor)}</p>
    <p>${recorderCap} recorded it in ${where}, ${kind === 'spend' ? 'from' : 'into'} your ${a.name}. ${e.head ? `It ${kind === 'spend' ? 'comes out of' : 'goes back into'} your budget head for ${where}.` : ''}</p>
    <div class="group"><div class="kvb"><b>When</b><span>${date}</span></div></div>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button>
      ${home ? html`<button class="pill" @click=${go}>${can ? `Change it in ${where}` : `See it in ${where}`}</button>` : nothing}</div>`
    );
    return;
  }
  app.openSheet(
    () => html`<h2 class="title small">${movedTitle(e.moved, where)}</h2>
    <p class="big-amt">${formatAmount(Math.abs(e.moved), a.currency, a.minor)}</p>
    <div class="group">
      <div class="kvb"><b>${e.moved < 0 ? 'Into' : 'From'}</b><span>${optText(e.other, 'other')}, in ${where}</span></div>
      <div class="kvb"><b>When</b><span>${date}</span></div>
      <div class="kvb"><b>Recorded</b><span>In ${where} by ${recorder}</span></div>
    </div>
    <p class="help">It's copied from ${where}, so it changes only there.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button>
      ${home ? html`<button class="pill" @click=${go}>${can ? `Change it in ${where}` : `See it in ${where}`}</button>` : nothing}</div>`
  );
}

const signedMoney = (a: {currency: string; minor: number}, units: number) =>
  `${units > 0 ? '+' : ''}${formatAmount(Math.abs(units), a.currency, a.minor)}`;

// One entry on an account's page: what it was, and what it added to this account. Tapping opens it, if your role may edit
// it; a correction opens only to be deleted. An entry changed since the account balanced says who changed it, and when.
function entryRow(app: App, a: RowAccount, e: Entry): TemplateResult {
  const me = meHex(app);
  const who = (id: string | undefined, name: string | null) =>
    id === me ? 'you' : (name ?? 'someone');
  const by = e.by && e.by !== me ? `. By ${e.byName ?? 'someone'}` : '';
  const isChanged = !!a.balancedSeq && (e.changedSeq ?? 0) > a.balancedSeq;
  const note = optText(e.note, 'note');
  const tag = (
    isChanged
      ? e.changedBy !== me && e.changedByIsUsername
      : e.by && e.by !== me && e.byIsUsername
  )
    ? html`<span class="tag">Username</span>`
    : nothing;
  const changed = isChanged
    ? `. Changed by ${who(e.changedBy, e.changedByName)} ${dayLabel(
        e.changedAt ?? 0
      )
        .replace(/^(Today|Yesterday)$/, d => d.toLowerCase())
        .replace(/^(\d)/, 'on $1')}`
    : '';
  if (e.type === 'moved') {
    const recorder =
      e.recorded_by === me
        ? 'you'
        : (optText(e.recorded_by_name, 'recorded_by_name') ?? 'someone');
    const copy = html`<span class="ico neutral"><ib-icon name="swap"></ib-icon></span>
      <span><span class="what">${entryTitle(e)}</span><span class="meta">${e.kind === 'spend' || e.kind === 'refund' ? copyHead(e) : `${e.moved < 0 ? 'Into' : 'From'} ${optText(e.other, 'other')}. `}Recorded in ${readers.str(e.where, 'where')} by ${recorder}</span></span>
      <span class="amt ${e.moved > 0 ? 'in' : ''}">${signedMoney(a, e.moved)}</span>`;
    return html`<button class="entry" @click=${() => copySheet(app, a, e)}>${copy}</button>`;
  }
  const meta = e.unsent
    ? `${e.type === 'refund' ? 'Refund' : 'Spend'}. Not sent yet`
    : e.type === 'transfer'
      ? `Transfer${changed ? '' : ', not spend'}${changed || by}`
      : e.type === 'spend' || e.type === 'refund'
        ? `${e.type === 'spend' ? 'Spend' : 'Refund'}${changed || by}`
        : e.type === 'correction'
          ? `${note || "The cause wasn't found"}${by}`
          : e.type === 'emi'
            ? `${e.head ? `On ${e.headName ?? 'a budget head'}. ` : ''}Principal ${formatAmount(readers.num(e.principal, 'principal'), a.currency, a.minor)}, interest ${formatAmount(readers.num(e.amount, 'amount') - readers.num(e.principal, 'principal'), a.currency, a.minor)}${e.head ? '' : ', as income'}${changed || by}`
            : `Income${e.whose === me ? ', yours' : ''}${changed || by}`;
  const amount = html`<span class="amt ${e.moved > 0 ? 'in' : ''}">${signedMoney(a, e.moved)}</span>`;
  const inner = html`<span class="ico neutral"><ib-icon name=${e.type === 'transfer' ? 'swap' : e.type === 'correction' ? 'tick' : e.type === 'spend' ? 'cart' : e.type === 'emi' ? 'loan' : 'in'}></ib-icon></span>
    <span><span class="what">${entryTitle(e)}</span>${tag}<span class="meta">${meta}${note && e.type !== 'correction' ? `. ${note}` : ''}</span></span>${amount}`;
  if (e.type === 'correction') {
    return !a.closed && may(app, 'correction', 'delete')
      ? html`<button class="entry" id="entry-${e.id}" @click=${() => deleteCorrection(app, a, {id: e.id, amount: e.moved})}>${inner}</button>`
      : html`<div class="entry" id="entry-${e.id}">${inner}</div>`;
  }
  return (!a.closed || a.member) && may(app, e.type, 'update') // a stopped member's account: it opens to read
    ? html`<button class="entry" @click=${() => void (e.type === 'spend' || e.type === 'refund' ? spendSheet(app, e.type, e) : e.type === 'emi' ? emiSheet(app, readers.str(e.loan, 'loan'), {e}) : entrySheet(app, e.type, e))}>${inner}</button>`
    : html`<div class="entry">${inner}</div>`;
}

// Refused while it holds, or is owed, a long-term head's money (9b): it says which, and offers the transfer that settles it
// (14b), or when its money already left without naming the head, that transfer (16c).
async function closeSheet(
  app: App,
  a: Account,
  using: Sharing[] = []
): Promise<void> {
  const b = await call('budget', app.current, localDay()).catch(() => null);
  const holds = (b?.heads ?? []).flatMap(h =>
    (h.holding?.rows ?? [])
      .filter(r => r.account === a.id && r.n !== 0)
      .map(r => ({h, n: r.n}))
  );
  if (holds.length) {
    await holdsSheet(app, a, holds);
    return;
  }
  const close = () =>
    app.run(async () => {
      await call('closeAccount', app.current, a.id);
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">Close ${a.name}?</h2>
    <p>It leaves the lists you pick from. Its entries and their history stay, and so does everything about it in the Log.</p>
    ${using.length ? html`<p>${list(using.map(h => h.name ?? 'A household'))} can't use it after this.</p>` : nothing}
    ${
      a.balance === 0
        ? html`<p class="dim">Its balance is ${money(a)}. You can reopen it from Books.</p>`
        : html`<p class="dim">Its balance is ${money(a)}. Only an account at ${formatAmount(0, a.currency, a.minor)} can be closed: move the money out first.</p>`
    }
    ${offline(app, 'Accounts need')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it open</button>
      <button class="pill" ?disabled=${app.busy || !app.online || a.balance !== 0} @click=${close}>Close account</button></div>`
  );
}

async function holdsSheet(
  app: App,
  a: Account,
  holds: Array<{h: Head; n: number}>
): Promise<void> {
  const {h, n} = holds[0];
  const amt = (units: number) => formatAmount(units, h.currency, h.minor);
  const forHead = {
    head: h.id,
    name: h.name,
    accounts: h.holding?.accounts ?? [],
    currency: h.currency,
    minor: h.minor,
  };
  const what = holds.map(x =>
    x.n > 0
      ? `${amt(x.n)} for ${x.h.name}`
      : `what ${x.h.name} owes it, ${amt(-x.n)}`
  );
  // Its money gone, but still holding some for a head: a transfer out of it didn't say it was for that head.
  const untold =
    n > 0 && a.balance <= 0
      ? (
          await call('accountEntries', app.current, a.id).catch(
            (): Entry[] => []
          )
        ).find(e => e.type === 'transfer' && e.from === a.id && !e.head)
      : null;
  const act =
    n < 0
      ? () =>
          void entrySheet(app, 'transfer', undefined, undefined, false, {
            ...forHead,
            amount: -n,
            from: null,
            to: a.id,
          })
      : untold
        ? () =>
            void entrySheet(app, 'transfer', untold, undefined, false, forHead)
        : a.balance > 0
          ? () =>
              void entrySheet(app, 'transfer', undefined, undefined, false, {
                ...forHead,
                amount: Math.min(n, a.balance),
                from: a.id,
                to: null,
              })
          : null;
  app.openSheet(
    () => html`<h2 class="title small">${a.name} can't be closed yet</h2>
    ${
      untold
        ? html`<p>It still holds ${amt(n)} for ${h.name}, but its money has gone: the transfer that moved it out didn't say it was for ${h.name}.</p>`
        : n < 0
          ? html`<p>${h.name} owes it ${amt(-n)}. Each month's money for ${h.name} goes back into it, or move it back now with a transfer for ${h.name}.</p>`
          : html`<p>It holds ${list(what)}. Move it out with a transfer for ${h.name} first.</p>`
    }
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it open</button>
      ${act && may(app, 'head') ? html`<button class="pill" @click=${act}>${untold ? 'Open that transfer' : 'Record transfer'}</button>` : nothing}</div>`
  );
}

function deleteSheet(app: App, a: Account): void {
  const remove = () =>
    app.run(async () => {
      await call('deleteAccount', app.current, a.id);
      app.closeSheet();
      app.go('/books');
    });
  app.openSheet(
    () => html`<h2 class="title small">Delete ${a.name}?</h2>
    <p>It has no entries, so nothing else changes. It leaves Books for good.</p>
    <p class="dim">The Log keeps a line saying it was added and deleted.</p>
    ${offline(app, 'Accounts need')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${remove}>Delete account</button></div>`
  );
}

// --- adding and editing ----------------------------------------------------------------------------------------------

// Add, or N on a laptop: the main currency first, if the workspace has none yet.
export function startAdding(app: App): void {
  if (app.workspace?.currency) accountSheet(app);
  else mainCurrencySheet(app, main => accountSheet(app, undefined, main));
}

// main: the workspace's main currency, when it was set a moment ago and the app hasn't read it back yet.
function accountSheet(
  app: App,
  a?: Account,
  main = readers.str(app.workspace?.currency)
): void {
  const cardDay = (k: string) =>
    String(readers.opt(readers.num)(a?.[k], k) ?? '');
  const v: AccountForm = a
    ? {
        type: a.type,
        own_type: optStr(a.own_type, 'own_type') ?? '',
        owed: a.owed === true,
        name: a.name,
        currency: a.currency,
        amount: plain(a),
        opened: a.opened,
        lent_to: optStr(a.lent_to, 'lent_to') ?? '',
        principal: a.principal
          ? typedAmount(readers.num(a.principal, 'principal'), a)
          : '',
        first_emi: optStr(a.first_emi, 'first_emi') ?? '',
        follows:
          isLoan(a) &&
          Math.abs(a.opening) ===
            openingFor(a, readers.num(a.principal, 'principal'), a.opened),
        amountTouched: false,
        entries: null,
        statement_day: cardDay('statement_day'),
        due_day: cardDay('due_day'),
        naming: false,
      }
    : {
        type: 'savings',
        own_type: '',
        owed: false,
        name: '',
        currency: main,
        amount: '',
        opened: localDay(),
        lent_to: '',
        principal: '',
        first_emi: '',
        follows: false,
        amountTouched: false,
        entries: null,
        statement_day: '',
        due_day: '',
        naming: false,
      }; // statement_day, due_day: a card's (step 4, part 5)
  const loans: Record<string, LoanDraft> = {
    loan_taken: {...loanDraft('loan_taken'), type: 'loan_taken'},
    loan_given: {...loanDraft('loan_given'), type: 'loan_given'},
  };
  // Types named before are chips like the others (agreed); "Your own type" names a new one.
  const owns = new Map<string, boolean>();
  for (const x of state(app).accounts ?? []) {
    const own = optStr(x.own_type, 'own_type');
    if (x.type === 'own' && own && !owns.has(own))
      owns.set(own, x.owed === true);
  }
  v.naming = v.type === 'own' && !owns.has(v.own_type);
  const set = (k: FormKey) => (e: Event) => (v[k] = valueOf(e.target));
  const pick = (type: string, own?: string) => {
    v.type = type;
    v.naming = type === 'own' && own === undefined;
    if (own !== undefined) [v.own_type, v.owed] = [own, owns.get(own) ?? false];
    else if (v.naming) [v.own_type, v.owed] = ['', false];
    app.requestUpdate();
  };
  const save = (e: SubmitEvent) => {
    e.preventDefault();
    void app.run(async () => {
      const name = v.name.trim();
      if (!name) throw new Error('Give the account a name');
      if (Array.from(name).length > NAME_MAX)
        throw new Error(`Keep the name to ${NAME_MAX} characters`);
      if (v.type === 'own' && !v.own_type.trim())
        throw new Error('Name your type');
      if (Array.from(v.own_type.trim()).length > TYPE_MAX)
        throw new Error(`Keep the type to ${TYPE_MAX} characters`);
      if (!v.opened) throw new Error('Pick the day its balance is from');
      const minor = a ? a.minor : minorUnits(v.currency);
      if (isLoan(v)) {
        if (a) {
          const units = parseAmount(v.principal, minor);
          if (!units || units <= 0)
            throw new Error(
              `Type the amount as a number, like ${typedAmount(60000000, a)}`
            );
          const owed = parseAmount(v.amount || '0', minor);
          if (owed === null)
            throw new Error(
              `Type what's owed as a number, like ${typedAmount(60000000, a)}`
            );
          const lent = v.lent_to.trim();
          if (Array.from(lent).length > NAME_MAX)
            throw new Error(`Keep the name to ${NAME_MAX} characters`);
          const opening = owes(v.type, false) ? -owed : owed;
          const fields: wire.Fields = {
            name,
            principal: units,
            opening,
            opened: v.opened,
          };
          const lentTo = lent || optStr(a.lent_to, 'lent_to');
          if (a.type === 'loan_given' && lentTo) fields.lent_to = lentTo;
          const firstEmi = a.first_emi && v.first_emi ? v.first_emi : undefined;
          if (firstEmi) fields.first_emi = firstEmi;
          const base = readers.opt(readers.str)(a.emi_base_on);
          if (base && v.opened > base)
            throw new Error(
              `That day has to be on or before ${fullDay(base)}, when the EMIs were added`
            );
          if (base && firstEmi !== undefined && firstEmi <= base)
            throw new Error(
              `The first EMI has to be after ${fullDay(base)}, when the EMIs were added`
            );
          const changed = changedFields(fields, a);
          const l = loanOf(a);
          if (l && !base && changed.principal !== undefined)
            changed.terms = reworkEmis(
              {...l, first_emi: firstEmi ?? l.first_emi},
              units
            ); // 11b
          if (l && base && changed.opening !== undefined) {
            // 14a
            const entries =
              v.entries ?? (await call('accountEntries', app.current, a.id));
            const r = rebase(
              {...l, first_emi: firstEmi ?? l.first_emi},
              owedAt({...a, opening}, entries, base)
            );
            if (!r)
              throw new Error(
                `Nothing was left on ${fullDay(base)} to work the EMIs out on`
              );
            Object.assign(changed, r);
          }
          if (Object.keys(changed).length)
            await call('editAccount', app.current, a.id, changed);
        } else {
          followOpening(loans[v.type], v.opened, {currency: v.currency, minor});
          await call('addAccount', app.current, {
            name,
            type: v.type,
            opened: v.opened,
            currency: v.currency,
            ...loanSave(loans[v.type], {currency: v.currency, minor}),
          });
        }
        app.closeSheet();
        return;
      }
      const units = parseAmount(v.amount || '0', minor);
      if (units === null)
        throw new Error(
          `Type the balance as a number, like ${typedAmount(12000000, {currency: v.currency, minor})}`
        );
      const fields: wire.Fields = {
        name,
        type: v.type,
        opening: owes(v.type, v.owed) ? -units : units,
        opened: v.opened,
      };
      if (v.type === 'own')
        Object.assign(fields, {
          own_type: v.own_type.trim(),
          owed: v.owed,
        });
      if (v.type === 'card' && (v.statement_day || v.due_day)) {
        // both or neither (1a)
        if (!v.statement_day || !v.due_day)
          throw new Error('Pick both days, or neither');
        Object.assign(fields, {
          statement_day: +v.statement_day,
          due_day: +v.due_day,
        });
      }
      if (a) {
        const changed = changedFields(fields, a);
        if (Object.keys(changed).length)
          await call('editAccount', app.current, a.id, changed);
      } else {
        await call('addAccount', app.current, {
          ...fields,
          currency: v.currency,
        });
      }
      app.closeSheet();
    });
  };
  const render = (): TemplateResult => {
    const owed = owes(v.type, v.owed);
    const loan = isLoan(v);
    const currencyRow = a
      ? nothing
      : html`<div class="field"><span>Currency</span><span class="line"><span>${currencyLabel(v.currency)}</span>
      <button type="button" class="link" @click=${() =>
        pickCurrency(
          app,
          c => {
            v.currency = c;
            app.openSheet(render);
          },
          () => app.openSheet(render)
        )}>Change</button></span></div>`;
    const title = a
      ? 'Edit account'
      : loan
        ? v.type === 'loan_taken'
          ? 'Add a loan taken'
          : 'Add a loan given'
        : 'Add an account';
    // A loan stays the loan it was, and an account doesn't become one: editing offers neither.
    const types = ACCOUNT_TYPES.filter(
      ([key]) => key !== 'own' && !(a && isLoan({type: key}))
    );
    return html`<h2 class="title small">${title}</h2>
      <form @submit=${save} novalidate>
        ${
          a && loan
            ? loanEdit(app, a, v, set)
            : html`
        <div class="chips" role="radiogroup" aria-label="Type">${types.map(
          ([key, label]) =>
            html`<label><input type="radio" name="type" .checked=${v.type === key} @change=${() => pick(key)}><span>${label}</span></label>`
        )}
          ${[...owns.keys()].map(own => html`<label><input type="radio" name="type" .checked=${v.type === 'own' && !v.naming && v.own_type === own} @change=${() => pick('own', own)}><span>${own}</span></label>`)}
          <label><input type="radio" name="type" .checked=${v.naming} @change=${() => pick('own')}><span>Your own type</span></label></div>
        ${
          loan
            ? loanFields(
                app,
                v,
                loans[v.type],
                {currency: v.currency, minor: minorUnits(v.currency)},
                set,
                currencyRow
              )
            : html`
        ${
          v.naming
            ? html`<div class="group"><label class="field"><span>Type</span><input .value=${v.own_type} @input=${set('own_type')} required></label></div>
          <div class="seg own-side" role="radiogroup" aria-label="Held or owed">
            <label><input type="radio" name="side" .checked=${!v.owed} @change=${() => {
              v.owed = false;
              app.requestUpdate();
            }}><span>Money you hold</span></label>
            <label><input type="radio" name="side" .checked=${v.owed} @change=${() => {
              v.owed = true;
              app.requestUpdate();
            }}><span>Money you owe</span></label></div>`
            : nothing
        }
        <div class="group">
          <label class="field"><span>Name</span><input .value=${v.name} @input=${set('name')} required ?autofocus=${!a}></label>
          ${currencyRow}
          <label class="field"><span>${owed ? 'Owed on that day' : 'Balance on the day you start'}</span><input class="amt-in" inputmode="decimal" .value=${v.amount} @input=${set('amount')} placeholder=${formatAmount(0, v.currency, a ? a.minor : minorUnits(v.currency))}></label>
          <label class="field"><span>That day</span><input type="date" .value=${v.opened} @input=${set('opened')} required></label>
          ${v.type === 'card' ? cardDays(v, set, !!a?.statement_day) : nothing}
          ${a ? html`<div class="field ro"><span>Currency</span><span class="line">${currencyLabel(a.currency)}</span></div>` : nothing}
        </div>
        <p class="help">${a ? "The currency can't change. For another, add an account." : "Take it from a statement or the bank's app."}</p>
        ${v.type === 'card' ? html`<p class="help">Both days are on your card's statement. It's due on the first due day after the statement day, in the same month or the next.</p>` : nothing}`
        }`
        }
        ${offline(app, 'Accounts need')}${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online}>${a ? 'Save changes' : loan ? 'Add loan' : 'Add account'}</button></div>
        ${a && loan ? html`<p class="foot-links"><button type="button" class="link" @click=${() => termsSheet(app, a, () => app.openSheet(render))}>${Array.isArray(a.terms) && a.terms.length ? 'Change the terms' : 'Add EMIs'}</button></p>` : nothing}
      </form>`;
  };
  app.openSheet(render);
}

// A card's statement and due days, from its statement (1a). Once set they can change but not be cleared.
function cardDays(
  v: AccountForm,
  set: (k: FormKey) => (e: Event) => void,
  kept: boolean
): TemplateResult {
  const pickDay = (
    k: 'statement_day' | 'due_day',
    label: string
  ) => html`<label class="field"><span>${label}</span><select aria-label=${label} @change=${set(k)}>
    ${kept ? nothing : html`<option value="" ?selected=${!v[k]}>None</option>`}
    ${Array.from({length: 31}, (unused, i) => i + 1).map(d => html`<option value=${d} ?selected=${+v[k] === d}>${ordinal(d)}</option>`)}</select></label>`;
  return html`${pickDay('statement_day', 'Statement day')}${pickDay('due_day', 'Due day')}`;
}

// A loan's own fields when editing it: who it was lent to, the amount, the first EMI's day, and what was owed at the start.
// Its terms change in their own sheet, from an EMI on.
function loanEdit(
  app: App,
  a: Account,
  v: AccountForm,
  set: (k: FormKey) => (e: Event) => void
): TemplateResult {
  const given = a.type === 'loan_given';
  const base = readers.opt(readers.str)(a.emi_base_on);
  const upd = (k: FormKey) => (e: Event) => {
    set(k)(e);
    if (k === 'amount') v.amountTouched = true;
    app.requestUpdate();
  };
  const P = parseAmount(v.principal, a.minor);
  if (base && v.entries === null) {
    v.entries = undefined;
    void call('accountEntries', app.current, a.id).then(
      rows => {
        v.entries = rows;
        app.requestUpdate();
      },
      () => {}
    );
  }
  // Q15: the starting balance follows a new amount while it's what the old terms gave.
  if (v.follows && !v.amountTouched && P && P > 0)
    v.amount =
      P === a.principal
        ? plain(a)
        : typedAmount(
            openingFor(
              a,
              P,
              v.opened,
              v.first_emi || optStr(a.first_emi, 'first_emi')
            ),
            a
          );
  const owedNow = parseAmount(v.amount || '0', a.minor);
  const leftThen =
    base && v.entries && owedNow !== null && owedNow !== Math.abs(a.opening)
      ? owedAt({...a, opening: owedSign(a) * owedNow}, v.entries, base)
      : null;
  return html`<div class="group">
      ${given ? html`<label class="field"><span>Lent to</span><input .value=${v.lent_to} @input=${set('lent_to')}></label>` : nothing}
      <label class="field"><span>Name</span><input .value=${v.name} @input=${set('name')} required></label>
      <label class="field"><span>${given ? 'Amount lent' : 'Amount borrowed'}</span><input class="amt-in" inputmode="decimal" .value=${v.principal} @input=${upd('principal')}></label>
      ${a.first_emi ? html`<label class="field"><span>First EMI</span><input type="date" min=${base ?? nothing} .value=${v.first_emi} @input=${upd('first_emi')}></label>` : nothing}
      <label class="field"><span>${given ? 'Owed to you on the day you start' : 'Owed on the day you start'}</span><input class="amt-in" inputmode="decimal" .value=${v.amount} @input=${upd('amount')}></label>
      <label class="field"><span>That day</span><input type="date" max=${base ?? nothing} .value=${v.opened} @input=${upd('opened')} required></label>
      <div class="field ro"><span>Currency</span><span class="line">${currencyLabel(a.currency)}</span></div>
    </div>
    ${Array.isArray(a.terms) && a.terms.length && !base && P !== a.principal ? html`<p class="help">The EMIs will be worked out again from this amount, still ending on the same day.</p>` : nothing}
    ${leftThen !== null && leftThen > 0 ? html`<p class="help">The EMIs will be worked out again on what was left on ${fullDay(base!)}, now ${formatAmount(leftThen, a.currency, a.minor)}, still ending on the same day.</p>` : nothing}`;
}

// The opening balance as it was typed: positive, owed or held.
function plain(a: {
  side?: string;
  opening: number;
  currency: string;
  minor: number;
}): string {
  const units = owedSign(a) * a.opening;
  return formatAmount(units, a.currency, a.minor).replace(/[^\d,.−]/g, '');
}

// --- currencies --------------------------------------------------------------------------------------------------------

// Every currency the browser knows, found by name, symbol or code: exact matches, then word starts, then the rest, each
// by name. The main currency sits at the top until something's typed.
export function pickCurrency(
  app: App,
  done: (c: string) => void,
  back: () => void
): void {
  const all = currencies().map(c => ({
    c,
    name: cap(currencyName(c)),
    symbol: currencySymbol(c),
  }));
  const main = app.workspace?.currency;
  const v = {q: ''};
  app.openSheet(() => {
    const q = v.q;
    const ranked = q.trim()
      ? all
          .map(x => ({
            x,
            r: Math.min(
              ...[x.name, x.symbol, x.c].map(t => matchRank(q, t) ?? 9)
            ),
          }))
          .filter(m => m.r < 9)
          .toSorted((m, n) => m.r - n.r || m.x.name.localeCompare(n.x.name))
          .map(m => m.x)
      : all.toSorted((x, y) =>
          x.c === main ? -1 : y.c === main ? 1 : x.name.localeCompare(y.name)
        );
    return html`<h2 class="title small">Currency</h2>
      <label class="search"><ib-icon name="search"></ib-icon><input type="search" aria-label="Find a currency" .value=${q} autofocus
        @input=${(e: Event) => {
          v.q = readers.elementOf(e.target, HTMLInputElement).value;
          app.requestUpdate();
        }}></label>
      <div class="curlist">${ranked.map(
        x => html`<button type="button" @click=${() => done(x.c)}><span>${marked(x.name, q)}</span>
        <span class="dim">${x.symbol === x.c ? x.c : `${x.symbol} ${x.c}`}</span></button>`
      )}</div>
      <div class="actions"><button type="button" class="pill quiet" @click=${back}>Back</button></div>`;
  });
}

// A workspace's main currency: asked when it's first needed. A household's is pre-filled from the personal workspace's,
// a personal one's from the browser's region.
export function mainCurrencySheet(
  app: App,
  then?: (main: string) => void
): void {
  const personal = app.workspaces.find(w => w.kind === 'personal');
  const fromPersonal =
    app.workspace?.kind === 'household'
      ? readers.nullable(readers.str)(personal?.currency)
      : null;
  const v = {
    currency: fromPersonal ?? regionCurrency(navigator.language),
    changed: false,
  };
  const use = () =>
    app.run(async () => {
      const currency = readers.str(v.currency, 'currency'); // the button waits for one
      await call('setMainCurrency', app.current, currency);
      app.closeSheet();
      then?.(currency); // passed on: a refresh already under way may not have it yet
    });
  const render =
    (): TemplateResult => html`<h2 class="title small">${wsName(app.workspace)}'s main currency</h2>
    <p class="dim">New accounts start in it, and each one can use another. Totals are kept apart by currency, and nothing is converted.</p>
    <div class="group"><div class="field"><span>Main currency</span><span class="line"><span>${v.currency ? currencyLabel(v.currency) : 'None picked yet'}</span>
      <button type="button" class="link" @click=${() =>
        pickCurrency(
          app,
          c => {
            v.currency = c;
            v.changed = true;
            app.openSheet(render);
          },
          () => app.openSheet(render)
        )}>${v.currency ? 'Change' : 'Pick one'}</button></span></div></div>
    ${v.currency && !v.changed ? html`<p class="help">${fromPersonal ? `The same as ${wsName(personal)}'s.` : "Picked from this browser's region."}</p>` : nothing}
    ${offline(app, 'Accounts need')}${error(app.error)}
    <div class="actions"><button class="pill wide" ?disabled=${!v.currency || app.busy || !app.online} @click=${use}>${v.currency ? `Use ${currencyName(v.currency)}` : 'Use it'}</button></div>`;
  app.openSheet(render);
}
