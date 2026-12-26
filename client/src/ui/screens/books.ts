// Books (build.md, Step 2). This file holds the accounts of a workspace by
// currency, with held and owed money apart, and the page of each account.
// It also holds the sheets to add, change, close, reopen and delete an
// account. Other sheets select a currency and set the main currency of the
// workspace.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../tallybound.ts';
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
/** An account of a member that Home can use. */
type MemberAccount = Result<'memberAccounts'>[number];
/** An entry on the page of an account. */
type Entry = Result<'accountEntries'>[number];
/** A household that you can let use a personal account. */
type Sharing = Result<'sharing'>[number];
/** A budget head, as Books reads it to find the money that an account holds. */
type Head = Result<'budget'>['heads'][number];
/**
 * An account as the rows of its page read it: an account of Home itself, or
 * an account of a member.
 */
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
/**
 * The data of the sheet to add or change an account, while the sheet is open.
 */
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
/**
 * The state of Books: the accounts and the data that loads with them. It also
 * holds the entries of an account page, and the households that can use the
 * account.
 */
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
 * Read the date of an entry.
 *
 * @param e - The entry.
 * @returns The date.
 * @throws `Malformed` if the date is not text.
 */
const dateOf = (e: Entry): string => readers.str(e.date, 'date');
/**
 * Read the value of a field: an input or a select.
 *
 * @param t - The target of the event.
 * @returns The value of the field.
 * @throws `Malformed` if the target is not a field.
 */
const valueOf = (t: EventTarget | null): string =>
  t instanceof HTMLSelectElement ? t.value : readers.fieldValue(t);
/**
 * Format an amount in a currency, with its sign.
 *
 * @param x - The currency and its decimal places.
 * @param n - The amount.
 * @returns The amount as text.
 */
const amountIn = (x: {currency: string; minor: number}, n: number): string =>
  formatAmount(n, x.currency, x.minor);

/**
 * Load the accounts and the data that Books shows with them.
 *
 * In a household, this also loads the accounts of members that Home can use,
 * and the debts between members. If a load does not work, the screen shows the
 * error.
 *
 * @param app - The app.
 */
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
    // For "Between members" (step 4, part 2).
    if (household) v.debts = await call('debts', app.current);
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

/**
 * Get the accounts, and load them one time for each generation of the app.
 *
 * @param app - The app.
 * @returns The accounts, or `undefined` while they load.
 */
function accounts(app: App): Shown[] | undefined {
  const v = state(app);
  loadOnce(v, app, () => void load(app));
  return v.accounts;
}

/**
 * Change the first letter of a name to a capital letter.
 *
 * @param s - The name.
 * @returns The name with a capital first letter.
 */
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/**
 * Write the name of a currency with its symbol, for example
 * "Indian rupee (₹)".
 *
 * @param c - The currency code.
 * @returns The name and the symbol.
 */
export const currencyLabel = (c: string): string =>
  `${cap(currencyName(c))} (${currencySymbol(c)})`;
/**
 * Format the balance of an account, or a different amount of it.
 *
 * An amount that is owed shows as a positive amount.
 *
 * @param a - The account.
 * @param units - The amount in the smallest unit. If there is no amount, the
 * balance.
 * @returns The amount as text.
 */
const money = (
  a: {side?: string; balance: number; currency: string; minor: number},
  units: number = a.balance
) => formatAmount(owedSign(a) * units, a.currency, a.minor);

/**
 * Write the part of the meta line of an account that comes after its type.
 *
 * The part tells if the account matched the bank when the user last
 * reconciled it. It is "Balanced" on a day, "Changed since it balanced" (in
 * the accent color), or the words in `never`.
 *
 * @param a - The account.
 * @param never - The words for an account that has no balanced date. If they
 * are empty, the part is empty.
 * @returns The part, with ". " at the start, or "".
 */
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
/**
 * Show an account as a row in Books.
 *
 * @param a - The account.
 * @returns The row, as a link to the page of the account.
 */
const row = (
  a: Shown
) => html`<a class="entry" id="account-${a.id}" href="/books/${a.id}"><span class="ico neutral"><ib-icon name=${typeIcon(a)}></ib-icon></span>
  <span><span class="what">${a.name}${sticker(a.sticker, `books-${a.id}`)}</span><span class="meta">${isLoan(a) ? loanMeta(a) : typeLabel(a)}${cardDue(a)}${a.closed && a.closedAt ? `. Closed ${day(a.closedAt)}` : isLoan(a) || a.type === 'cash' ? status(a, '') : status(a)}</span></span>
  <span class="amt">${money(a)}</span></a>`;

/**
 * Write the due date of a card, while its statement is not paid and the date
 * is not past (7a).
 *
 * @param a - The account.
 * @returns The due date, with ". " at the start, or "".
 */
const cardDue = (a: Account) =>
  a.card?.left && a.card.due >= localDay()
    ? html`. <span class="next-t">Due ${isoDay(a.card.due)}</span>`
    : '';

/**
 * Write the reason that Home cannot use the account of a member.
 *
 * The owner is not in Home any more, or the owner stopped the use of the
 * account by Home.
 *
 * @param app - The app.
 * @param m - The account of the member.
 * @returns The line.
 */
const stoppedLine = (app: App, m: MemberAccount) => {
  const home = wsName(app.workspace);
  return !m.stopped
    ? `${m.ownerName ?? 'Its owner'} is not in ${home} any more`
    : `${m.mine ? 'You' : (m.ownerName ?? 'Its owner')} stopped letting ${home} use it`;
};
/**
 * Show an account of a member that Home can use, as a row.
 *
 * The row shows the owner of the account. It shows no balance, because Home
 * cannot see the balance.
 *
 * @param app - The app.
 * @param m - The account of the member.
 * @returns The row, as a link to the page of the account.
 */
const memberRow = (
  app: App,
  m: MemberAccount
) => html`<a class="entry" href="/books/${m.id}"><span class="face ${m.mine ? 'me' : ''}">${initial(m.mine ? 'Y' : (m.ownerName ?? '?'))}</span>
  <span><span class="what">${m.label}</span><span class="meta">${m.closed ? stoppedLine(app, m) : `${wsName(app.workspace)} sees only what it records with it`}</span></span>
  <span class="amt dim">–</span></a>`;

/**
 * Show Books: the accounts of the workspace by currency, with held and owed
 * money apart.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function books(app: App): TemplateResult {
  const all = accounts(app);
  if (!all) return html`${error(app.error)}`;
  const v = state(app);
  const members = v.members ?? [];
  /**
   * Open the list of the items that you can add.
   *
   * @returns No value.
   */
  const add = () => addList(app, () => startAdding(app));
  if (!all.length && !members.length) {
    // A debt is possible with no accounts. Thus "Between members" also shows
    // here.
    return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">No accounts yet</h1><p>Accounts and their balances appear here.</p>
      ${may(app, 'account') ? html`<p><button class="pill" @click=${() => startAdding(app)}>Add an account</button></p>` : nothing}${error(app.error)}</div>
      ${betweenMembers(app, v.debts, !!v.stickersOn)}`;
  }
  const open = all.filter(a => !a.closed);
  const closed = all.filter(a => a.closed);
  const main = app.workspace?.currency;
  /**
   * Compare two currencies, for the sequence of Books.
   *
   * The main currency is first. The other currencies follow in the sequence of
   * their names.
   *
   * @param x - A currency code.
   * @param y - A different currency code.
   * @returns A number less than 0 if `x` comes first, or more than 0 if `y`
   * comes first.
   */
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

/**
 * Show the line that tells if the entries are correct.
 *
 * The data from `toReconcile` tells this. If no account is left to reconcile,
 * the screen shows the green line with the stamp.
 *
 * @param app - The app.
 * @param open - The open accounts.
 * @returns The line, or `nothing` if `toReconcile` gives nothing.
 */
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

/**
 * Show the sum of Books for each currency (build.md, Books).
 *
 * The budget heads, plus the money that is not given to a budget head,
 * are equal to the money in the accounts. Each loan counts from the day that
 * it was added.
 *
 * @param app - The app.
 * @param shown - The currencies that Books shows, in their sequence.
 * @returns The sums, or `nothing` if the budget is not loaded.
 */
function sumBoxes(app: App, shown: string[]): TemplateResult | typeof nothing {
  const b = state(app).budget;
  if (!b) return nothing;
  const order = [...new Set([...shown, ...Object.keys(b.sums)])].filter(
    c => b.sums[c]
  );
  return html`${order.map(c => {
    const x = b.sums[c];
    const m = minorUnits(c);
    /**
     * Format an amount, with a minus sign if it is less than 0.
     *
     * @param units - The amount.
     * @returns The amount as text.
     */
    const amt = (units: number) =>
      `${units < 0 ? '−' : ''}${formatAmount(Math.abs(units), c, m)}`;
    const over = x.notYetGiven < 0;
    return html`<div class="panel sum">${order.length > 1 ? html`<h3>${cap(currencyName(c, true))}</h3>` : nothing}
      ${over ? html`<p class="ok-line over">Budget heads have more than your accounts</p>` : nothing}
      <div class="eq"><span>Budget heads</span><span class="amt">${amt(x.heads)}</span><span>Not yet given to a budget head</span><span class="amt ${over ? 'over' : ''}">${amt(x.notYetGiven)}</span>
        <span class="total">In your accounts</span><span class="amt total">${amt(x.inAccounts)}</span></div>
      ${over ? html`<p class="help">Budget heads got ${amt(-x.notYetGiven)} more than your accounts hold. Future income can cover it. Or, move money from a head.</p>` : nothing}
      ${x.loans ? html`<p class="help">Loans count from the day they were added.</p>` : nothing}</div>`;
  })}`;
}

/**
 * Show a notice for long-term heads whose accounts hold more or less than the
 * heads saved (4b, 15a).
 *
 * Each person who sees Books sees this notice.
 *
 * @param app - The app.
 * @returns The notice, or `nothing` if each long-term head matches.
 */
function notMatching(app: App): TemplateResult | typeof nothing {
  const heads = state(app).budget?.notMatching ?? [];
  if (!heads.length) return nothing;
  /**
   * Write the difference between a long-term head and its accounts.
   *
   * @param x - The long-term head.
   * @returns The line.
   */
  const gap = (x: (typeof heads)[number]) =>
    x.gap > 0
      ? `${amountIn(x, x.gap)} not moved yet`
      : `Its accounts hold ${amountIn(x, -x.gap)} more than it has saved`;
  /**
   * Open the sheet with the long-term heads that do not match.
   *
   * @returns No value.
   */
  const show = () =>
    app.openSheet(
      () => html`<h2 class="title small">Long-term money that is different</h2>
    <div class="list">${heads.map(x => html`<a class="entry" href="/budget/${x.head}" @click=${() => app.closeSheet()}><span><span class="what">${x.name}</span><span class="meta">${gap(x)}</span></span><span></span></a>`)}</div>
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button></div>`
    );
  return html`<div class="notice info"><i></i><p>${heads.length === 1 ? '1 long-term head is' : `${heads.length} long-term heads are`} different from ${heads.length === 1 ? 'its' : 'their'} accounts.</p><button class="link" @click=${show}>Show them</button></div>`;
}

// --- One account -------------------------------------------------------------

/**
 * Show the page of one account.
 *
 * The id of the account is in the path. The page can also show the account
 * of a member.
 *
 * @param app - The app.
 * @returns The screen.
 */
export function account(app: App): TemplateResult {
  const all = accounts(app);
  if (!all) return html`${error(app.error)}`;
  const a = all.find(x => x.id === app.path.split('/')[2]);
  const v = state(app);
  const m = (v.members ?? []).find(x => x.id === app.path.split('/')[2]);
  if (!a && m) return memberPage(app, m);
  if (!a)
    return html`<h1 class="title">Not in Books</h1><p class="lede">This account is not in ${wsName(app.workspace)} any more. <a class="link" href="/books">Books</a></p>`;
  /**
   * Reopen the account.
   *
   * @returns `true` if the action worked.
   */
  const reopen = () => app.run(() => call('reopenAccount', app.current, a.id));
  const {entries, days} = entriesOf(app, a.id);
  const personal = app.workspace?.kind === 'personal';
  if (personal && v.sharingFor !== `${a.id}:${app.refreshes}`) {
    // The households set the sharing. Thus load it again after each refresh.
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
  // A part-payment goes into a loan taken. Money back comes out of a loan
  // given.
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
      c => html`<div class="cause"><b>Includes a correction</b><p><span class="amt ${c.amount > 0 && a.side !== 'owed' ? 'in' : ''}">${signedMoney(a, c.amount)}</span> on ${isoDay(c.date)}, when nobody found the cause. If you find it, delete the correction and reconcile again.</p>
      <button class="link" @click=${() => document.getElementById(`entry-${c.id}`)?.scrollIntoView({block: 'center'})}>See the correction</button></div>`
    )}
    ${
      !loan && (reconciling || adding)
        ? html`<p class="row-l">${reconciling ? html`<a class="pill" href="/books/${a.id}/reconcile">Reconcile</a>` : nothing}
      ${adding ? html`<button class="pill ${reconciling ? 'quiet' : ''}" @click=${() => addList(app, () => {}, a)}>Add</button>` : nothing}
      ${!a.closed && a.owner === undefined && may(app, 'import') ? html`<button class="link" @click=${() => void importSheet(app, a.id)}>Import</button>` : nothing}</p>`
        : nothing
    }
    ${a.closed && may(app, 'account', 'update') ? html`<p class="row-l"><button class="pill quiet" ?disabled=${app.busy || !app.online} @click=${reopen}>Reopen account</button></p>${offline(app, 'change accounts')}` : nothing}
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

/**
 * Show the statement of a card (step 4, part 5).
 *
 * It shows the amount that was owed at the statement, the amount paid
 * after it, and the amount that is left (3a). It shows the minimum that the
 * user typed from the statement (2b), and the due date. It also has "Pay it"
 * (6a). Below it are the earlier statements, the newest first.
 *
 * @param app - The app.
 * @param a - The card.
 * @param c - The statements of the card.
 * @returns The statement and the earlier statements.
 */
function cardBlock(
  app: App,
  a: Account,
  c: NonNullable<Account['card']>
): TemplateResult {
  /**
   * Format an amount in the currency of the account.
   *
   * @param n - The amount.
   * @returns The amount as text.
   */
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
      ${c.paid ? html`<div class="field ro"><span>${c.left ? `Paid since ${isoDay(c.statement)}` : 'Paid'}</span><span class="amt">${cash(c.paid)}${c.left ? html`, <b>${cash(c.left)}</b> left` : nothing}</span></div>` : nothing}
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

/**
 * Open the sheet for the minimum due (2b).
 *
 * The user types the minimum from a statement, one time each month. If the
 * user types no minimum, the page shows no minimum.
 *
 * @param app - The app.
 * @param a - The card.
 * @param statement - The date of the statement.
 * @param minimum - The minimum at this time, if there is one.
 */
function minimumSheet(
  app: App,
  a: Account,
  statement: string,
  minimum?: number
): void {
  const v = {amount: minimum ? typedAmount(minimum, a) : ''};
  /**
   * Record the minimum when the user sends the form.
   *
   * @param e - The `submit` event.
   */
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
        @input=${(e: Event) => (v.amount = readers.fieldValue(e.target))} placeholder=${formatAmount(0, a.currency, a.minor)} autofocus></label></div>
      <p class="help">From the statement of ${isoDay(statement)}. Left blank, the page shows none.</p>
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
        <button class="pill" ?disabled=${app.busy}>Save</button></div>
    </form>`
  );
}

/**
 * Get the entries of an account, the newest first by the date of each entry,
 * in groups by day.
 *
 * The entries load again when the account or the generation of the app
 * changes.
 *
 * @param app - The app.
 * @param id - The id of the account.
 * @returns The entries, and the entries of each day.
 * @throws `Malformed` if the date of an entry is not text.
 */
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

/**
 * Join names into a list, for example "A, B and C".
 *
 * @param names - The names.
 * @returns The list.
 */
const list = (names: string[]) =>
  new Intl.ListFormat('en-GB', {type: 'conjunction'}).format(names);

/**
 * Show the page of the account of a member, in Home (build.md, Step 2).
 *
 * The page shows the entries that Home recorded with the account. It does not
 * show a balance, a starting balance or "Reconcile".
 *
 * @param app - The app.
 * @param m - The account of the member.
 * @returns The screen.
 */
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

/**
 * Open the sheet to let a household use one of your personal accounts
 * (build.md, Step 2).
 *
 * If there is more than one household, the user selects the household.
 *
 * @param app - The app.
 * @param a - The account.
 * @param sharing - The households, and if each one can use the account.
 */
function shareSheet(app: App, a: Account, sharing: Sharing[]): void {
  const v = {pick: sharing.find(h => !h.uses)!.id};
  /**
   * Let the selected household use the account.
   *
   * @returns `true` if the action worked.
   */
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
        }}><i></i><b>${wsName(x)}</b><small>${x.uses ? 'Can use it' : 'Cannot use it'}</small></label>`
            )}</div>`
          : nothing
      }
      <div class="group">
        <div class="kvb"><b>${h} sees</b><span>Its name, currency and starting day, and what ${h} records with it</span></div>
        <div class="kvb"><b>${h} does not see</b><span>Its balance, or anything else in your books</span></div>
        <div class="kvb"><b>${h} can</b><span>Move money with it in either direction, for example to add money to a joint account or to pay you back. Anyone in ${h} who records transfers can, spenders included. From step 3, pay spends from it too</span></div>
      </div>
      <p class="help">You can stop this at any time. The entries that ${h} recorded before stay.</p>
      ${offline(app, 'change accounts')}${error(app.error)}
      <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
        <button class="pill" ?disabled=${app.busy || !app.online} @click=${share}>Let ${h} use it</button></div>`;
  });
}

/**
 * Open the sheet to stop the use of your account by a household.
 *
 * @param app - The app.
 * @param a - The account.
 * @param h - The household.
 */
function stopSheet(app: App, a: Account, h: Sharing): void {
  const name = h.name ?? 'the household';
  /**
   * Stop the use of the account by the household.
   *
   * @returns `true` if the action worked.
   */
  const stop = () =>
    app.run(async () => {
      await call('shareAccount', h.id, a.id, true);
      app.closeSheet();
      state(app).sharingFor = null;
    });
  app.openSheet(
    () => html`<h2 class="title small">Stop letting ${name} use ${a.name}?</h2>
    <p>${name} cannot record new entries with it. The entries that ${name} recorded before stay, in ${name} and in your books.</p>
    ${offline(app, 'change accounts')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${stop}>Stop letting ${name} use it</button></div>`
  );
}

/**
 * Open your copy of a transfer, spend or refund that a household recorded
 * with your account (7a).
 *
 * The entry changes only in the household.
 *
 * @param app - The app.
 * @param a - Your account.
 * @param e - The copy of the entry.
 * @throws `Malformed` if a field of the entry has an incorrect type.
 */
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
  /**
   * Go to the account in the household.
   *
   * If your role in the household can change the entry, the entry opens there.
   *
   * @returns `true` if the action worked.
   */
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
  // A spend or a refund (version 9) shows the text of the drawing. It has no
  // "Into" or "From" rows, because there is no other account.
  if (kind !== 'transfer') {
    app.openSheet(
      () => html`<h2 class="title small">${copyTitle(e)}</h2>
    <p class="big-amt">${formatAmount(Math.abs(e.moved), a.currency, a.minor)}</p>
    <p>${recorderCap} recorded it in ${where}, ${kind === 'spend' ? 'from' : 'into'} your ${a.name}. ${e.head ? `It ${kind === 'spend' ? 'comes from' : 'goes into'} your budget head for ${where}.` : ''}</p>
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
    <p class="help">It is a copy from ${where}, so it changes only there.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button>
      ${home ? html`<button class="pill" @click=${go}>${can ? `Change it in ${where}` : `See it in ${where}`}</button>` : nothing}</div>`
  );
}

/**
 * Format an amount, with a plus sign if it is more than 0.
 *
 * @param a - The currency and its decimal places.
 * @param units - The amount.
 * @returns The amount as text.
 */
const signedMoney = (a: {currency: string; minor: number}, units: number) =>
  `${units > 0 ? '+' : ''}${formatAmount(Math.abs(units), a.currency, a.minor)}`;

/**
 * Show one entry on the page of an account: its title, and the amount that
 * it added to this account.
 *
 * A tap opens the entry, if your role can change it. You can open a correction
 * only to delete it. An entry that changed after the account balanced tells
 * who changed it, and when.
 *
 * @param app - The app.
 * @param a - The account.
 * @param e - The entry.
 * @returns The row.
 * @throws `Malformed` if a field of the entry has an incorrect type.
 */
function entryRow(app: App, a: RowAccount, e: Entry): TemplateResult {
  const me = meHex(app);
  /**
   * Give the name of a person: "you", or the name.
   *
   * @param id - The id of the person, if there is one.
   * @param name - The name of the person, or null.
   * @returns "you", the name, or "someone" if there is no name.
   */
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
          ? `${note || 'Nobody found the cause'}${by}`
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
  // A stopped account of a member: the entry opens, to read it.
  return (!a.closed || a.member) && may(app, e.type, 'update')
    ? html`<button class="entry" @click=${() => void (e.type === 'spend' || e.type === 'refund' ? spendSheet(app, e.type, e) : e.type === 'emi' ? emiSheet(app, readers.str(e.loan, 'loan'), {e}) : entrySheet(app, e.type, e))}>${inner}</button>`
    : html`<div class="entry">${inner}</div>`;
}

/**
 * Open the sheet to close an account.
 *
 * tallybound does not close an account while it holds money of a long-term
 * head, or while a long-term head owes it money (9b). Then the sheet tells
 * which head. It shows the transfer that makes this amount 0 (14b). If the
 * money of the account left in a transfer that did not name the head, the
 * sheet shows that transfer (16c).
 *
 * @param app - The app.
 * @param a - The account.
 * @param using - The households that can use the account.
 */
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
  /**
   * Close the account.
   *
   * @returns `true` if the action worked.
   */
  const close = () =>
    app.run(async () => {
      await call('closeAccount', app.current, a.id);
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">Close ${a.name}?</h2>
    <p>It leaves the lists you pick from. Its entries and their history stay, and so does everything about it in the Log.</p>
    ${using.length ? html`<p>${list(using.map(h => h.name ?? 'A household'))} cannot use it after this.</p>` : nothing}
    ${
      a.balance === 0
        ? html`<p class="dim">Its balance is ${money(a)}. You can reopen it from Books.</p>`
        : html`<p class="dim">Its balance is ${money(a)}. You can close only an account at ${formatAmount(0, a.currency, a.minor)}. Move the money out first.</p>`
    }
    ${offline(app, 'change accounts')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it open</button>
      <button class="pill" ?disabled=${app.busy || !app.online || a.balance !== 0} @click=${close}>Close account</button></div>`
  );
}

/**
 * Open the sheet that gives the reason that the account cannot close.
 *
 * The account holds money for a budget head, or a budget head owes it money.
 *
 * @param app - The app.
 * @param a - The account.
 * @param holds - The budget heads, and the amount that the account holds for
 * each one. An amount less than 0 is an amount that the budget head owes.
 */
async function holdsSheet(
  app: App,
  a: Account,
  holds: Array<{h: Head; n: number}>
): Promise<void> {
  const {h, n} = holds[0];
  /**
   * Format an amount in the currency of the budget head.
   *
   * @param units - The amount.
   * @returns The amount as text.
   */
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
  // The account has no money, but it still holds some for a head.
  // Thus a transfer out of it did not tell that it was for that head.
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
    () => html`<h2 class="title small">You cannot close ${a.name} now</h2>
    ${
      untold
        ? html`<p>It holds ${amt(n)} for ${h.name}, but the money is not in it. The transfer that moved the money did not say that it was for ${h.name}.</p>`
        : n < 0
          ? html`<p>${h.name} owes it ${amt(-n)}. Each month's money for ${h.name} goes into it. Or, move the money now with a transfer for ${h.name}.</p>`
          : html`<p>It holds ${list(what)}. Move it out with a transfer for ${h.name} first.</p>`
    }
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it open</button>
      ${act && may(app, 'head') ? html`<button class="pill" @click=${act}>${untold ? 'Open that transfer' : 'Record transfer'}</button>` : nothing}</div>`
  );
}

/**
 * Open the sheet to delete an account that has no entries.
 *
 * @param app - The app.
 * @param a - The account.
 */
function deleteSheet(app: App, a: Account): void {
  /**
   * Delete the account, and go back to Books.
   *
   * @returns `true` if the action worked.
   */
  const remove = () =>
    app.run(async () => {
      await call('deleteAccount', app.current, a.id);
      app.closeSheet();
      app.go('/books');
    });
  app.openSheet(
    () => html`<h2 class="title small">Delete ${a.name}?</h2>
    <p>It has no entries, so nothing else changes. It leaves Books for good.</p>
    <p class="dim">The Log keeps a line that shows it was added and deleted.</p>
    ${offline(app, 'change accounts')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${remove}>Delete account</button></div>`
  );
}

// --- Add and change ----------------------------------------------------------

/**
 * Start to add an account, from Add or from N on a laptop.
 *
 * If the workspace has no main currency, the user sets it first.
 *
 * @param app - The app.
 */
export function startAdding(app: App): void {
  if (app.workspace?.currency) accountSheet(app);
  else mainCurrencySheet(app, main => accountSheet(app, undefined, main));
}

/**
 * Open the sheet to add or change an account.
 *
 * @param app - The app.
 * @param a - The account to change, or `undefined` to add an account.
 * @param main - The main currency of the workspace. Give it if the app set it
 * just before this, and did not read it back.
 * @throws `Malformed` if a field of the account has an incorrect type, or if
 * there is no main currency.
 */
function accountSheet(
  app: App,
  a?: Account,
  main = readers.str(app.workspace?.currency)
): void {
  /**
   * Read a day of the card as text, for the form.
   *
   * @param k - "statement_day" or "due_day".
   * @returns The day, or "" if the account does not have it.
   * @throws Malformed if a field has an incorrect type.
   */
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
      }; // `statement_day` and `due_day` are for a card (step 4, part 5).
  const loans: Record<string, LoanDraft> = {
    loan_taken: {...loanDraft('loan_taken'), type: 'loan_taken'},
    loan_given: {...loanDraft('loan_given'), type: 'loan_given'},
  };
  // Types that the user named before are chips, as the other types are
  // (agreed). "Your own type" names a new type.
  const owns = new Map<string, boolean>();
  for (const x of state(app).accounts ?? []) {
    const own = optStr(x.own_type, 'own_type');
    if (x.type === 'own' && own && !owns.has(own))
      owns.set(own, x.owed === true);
  }
  v.naming = v.type === 'own' && !owns.has(v.own_type);
  /**
   * Make an event handler that keeps the value of a text field.
   *
   * @param k - The name of the field.
   * @returns The handler.
   */
  const set = (k: FormKey) => (e: Event) => (v[k] = valueOf(e.target));
  /**
   * Select a type of account.
   *
   * @param type - The type.
   * @param own - The name of a type that the user named before, if there is
   * one. If the type is "own" and this is not there, the user names a new type.
   */
  const pick = (type: string, own?: string) => {
    v.type = type;
    v.naming = type === 'own' && own === undefined;
    if (own !== undefined) [v.own_type, v.owed] = [own, owns.get(own) ?? false];
    else if (v.naming) [v.own_type, v.owed] = ['', false];
    app.requestUpdate();
  };
  /**
   * Add or change the account when the user sends the form.
   *
   * @param e - The `submit` event.
   */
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
              `Type what is owed as a number, for example ${typedAmount(60000000, a)}`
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
                `Nothing remained on ${fullDay(base)} to calculate the EMIs from`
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
        // A card has the two days or no day (1a).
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
  /**
   * Make the sheet.
   *
   * @returns The sheet.
   */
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
    // A loan stays the same type of loan, and an account cannot become a loan.
    // Thus a change does not show these types.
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
        <p class="help">${a ? 'You cannot change the currency. For a different currency, add an account.' : "Take it from a statement or the bank's app."}</p>
        ${v.type === 'card' ? html`<p class="help">Both days are on your card's statement. It is due on the first due day after the statement day, in the same month or the next.</p>` : nothing}`
        }`
        }
        ${offline(app, 'change accounts')}${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online}>${a ? 'Save changes' : loan ? 'Add loan' : 'Add account'}</button></div>
        ${a && loan ? html`<p class="foot-links"><button type="button" class="link" @click=${() => termsSheet(app, a, () => app.openSheet(render))}>${Array.isArray(a.terms) && a.terms.length ? 'Change the terms' : 'Add EMIs'}</button></p>` : nothing}
      </form>`;
  };
  app.openSheet(render);
}

/**
 * Show the fields for the statement day and the due day of a card (1a).
 *
 * The user takes the days from the statement. After the days are set, they
 * can change, but the user cannot clear them.
 *
 * @param v - The data of the form.
 * @param set - The function that makes the event handler for a field.
 * @param kept - `true` if the account has the days. Then the lists have no
 * "None".
 * @returns The fields.
 */
function cardDays(
  v: AccountForm,
  set: (k: FormKey) => (e: Event) => void,
  kept: boolean
): TemplateResult {
  /**
   * Show a list of the days of a month for one field.
   *
   * @param k - The name of the field.
   * @param label - The label of the field.
   * @returns The field.
   */
  const pickDay = (
    k: 'statement_day' | 'due_day',
    label: string
  ) => html`<label class="field"><span>${label}</span><select aria-label=${label} @change=${set(k)}>
    ${kept ? nothing : html`<option value="" ?selected=${!v[k]}>None</option>`}
    ${Array.from({length: 31}, (unused, i) => i + 1).map(d => html`<option value=${d} ?selected=${+v[k] === d}>${ordinal(d)}</option>`)}</select></label>`;
  return html`${pickDay('statement_day', 'Statement day')}${pickDay('due_day', 'Due day')}`;
}

/**
 * Show the fields of a loan, to change the loan.
 *
 * The fields are: the person that it was lent to, the amount, the day of the
 * first EMI, and the amount owed at the start. The terms change in a different
 * sheet, from an EMI on.
 *
 * @param app - The app.
 * @param a - The loan.
 * @param v - The data of the form.
 * @param set - The function that makes the event handler for a field.
 * @returns The fields.
 * @throws `Malformed` if a field of the loan has an incorrect type.
 */
function loanEdit(
  app: App,
  a: Account,
  v: AccountForm,
  set: (k: FormKey) => (e: Event) => void
): TemplateResult {
  const given = a.type === 'loan_given';
  const base = readers.opt(readers.str)(a.emi_base_on);
  /**
   * Make an event handler that keeps the value of a field, and shows it again.
   *
   * After a change to `amount`, the starting balance does not follow a new
   * amount (Q15).
   *
   * @param k - The name of the field.
   * @returns The handler.
   */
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
  // Q15: the starting balance follows a new amount while the balance is the
  // value from the terms before the change.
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
    ${Array.isArray(a.terms) && a.terms.length && !base && P !== a.principal ? html`<p class="help">tallybound will calculate the EMIs again from this amount. They end on the same day as before.</p>` : nothing}
    ${leftThen !== null && leftThen > 0 ? html`<p class="help">tallybound will calculate the EMIs again from what was left on ${fullDay(base!)}, now ${formatAmount(leftThen, a.currency, a.minor)}. They end on the same day as before.</p>` : nothing}`;
}

/**
 * Write the starting balance as the user typed it.
 *
 * The number is positive for money that is owed and for money that is held.
 *
 * @param a - The account.
 * @returns The starting balance, with no currency symbol.
 */
function plain(a: {
  side?: string;
  opening: number;
  currency: string;
  minor: number;
}): string {
  const units = owedSign(a) * a.opening;
  return formatAmount(units, a.currency, a.minor).replace(/[^\d,.−]/g, '');
}

// --- Currencies --------------------------------------------------------------

/**
 * Open the sheet to find and select a currency.
 *
 * The list has each currency that the browser knows. The user can find a
 * currency by name, symbol or code. Full matches come first, then matches at
 * the start of a word, then the other matches. In each part, the currencies
 * are in the sequence of their names. Until the user types a word, the main
 * currency is at the top.
 *
 * @param app - The app.
 * @param done - The function that gets the selected currency.
 * @param back - The function for "Back".
 */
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
          v.q = readers.fieldValue(e.target);
          app.requestUpdate();
        }}></label>
      <div class="curlist">${ranked.map(
        x => html`<button type="button" @click=${() => done(x.c)}><span>${marked(x.name, q)}</span>
        <span class="dim">${x.symbol === x.c ? x.c : `${x.symbol} ${x.c}`}</span></button>`
      )}</div>
      <div class="actions"><button type="button" class="pill quiet" @click=${back}>Back</button></div>`;
  });
}

/**
 * Open the sheet to set the main currency of a workspace.
 *
 * The sheet opens when the app must have the main currency for the first time.
 * For a household, the sheet starts with the main currency of the personal
 * workspace. For a personal workspace, it starts with the currency of the
 * region of the browser.
 *
 * @param app - The app.
 * @param then - The function that gets the main currency after it is set.
 * This function is optional.
 * @throws Malformed if a field has an incorrect type.
 */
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
  /**
   * Set the main currency, and give it to `then`.
   *
   * @returns `true` if the action worked.
   */
  const use = () =>
    app.run(async () => {
      // The button is off until there is a currency.
      const currency = readers.str(v.currency, 'currency');
      await call('setMainCurrency', app.current, currency);
      app.closeSheet();
      // Give the currency to `then`. A refresh that started before this
      // possibly does not have it.
      then?.(currency);
    });
  /**
   * Make the sheet.
   *
   * @returns The sheet.
   */
  const render =
    (): TemplateResult => html`<h2 class="title small">${wsName(app.workspace)}'s main currency</h2>
    <p class="dim">New accounts start in it, and each one can use another. tallybound keeps totals apart by currency and converts nothing.</p>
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
    ${offline(app, 'change accounts')}${error(app.error)}
    <div class="actions"><button class="pill wide" ?disabled=${!v.currency || app.busy || !app.online} @click=${use}>${v.currency ? `Use ${currencyName(v.currency)}` : 'Use it'}</button></div>`;
  app.openSheet(render);
}
