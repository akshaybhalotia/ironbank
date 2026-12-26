// Debts between members (build.md, Step 4, part 2). This file holds the sheet
// "Paid for someone", the list "Between members" on Home's Books, and the
// sheet "Settle up".
// In a debt, `paid_for` owes money to `paid_by`. In a settling, `paid_by` gives
// the money back to `paid_to`, by a transfer or outside Tallybound.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../tallybound.ts';
import {call, error} from '../util.ts';
import {isoDay, localDay, wsName} from '../words.ts';
import {
  currencyName,
  currencySymbol,
  formatAmount,
  minorUnits,
  parseAmount,
  typedAmount,
} from '../../money.ts';
import {LOAN_TYPES, NOTE_MAX} from '../../content.ts';
import {evenly} from '../../debts.ts';
import {sticker} from '../stickers.ts';
import {may, isEarner} from './entries.ts';
import {pickCurrency} from './books.ts';
import {historyLink} from './history.ts';
import type * as wire from '../../wire.ts';
import * as readers from '../../check.ts';

/** Debts between members, as the engine gives them. */
type Debts = Result<'debts'>;
/** The debts and settlings of two members in one currency. */
type Pair = Debts['pairs'][number];
/** A debt, with the amount of it that stays owed. */
type DebtRec = Pair['debts'][number];
/** A settling. */
type SettleRec = Pair['settles'][number];
/** A row below a pair: a debt or a settling. */
type Row = (DebtRec & {type: 'debt'}) | (SettleRec & {type: 'settle'});
/** The data for names: the names of the members and your id. */
type People = {
  me: string;
  names: Readonly<Record<string, {name: string | null}>>;
};
/**
 * An account that the transfer of a settling can use. It is an account of
 * Home itself, or an account that a member lets Home use.
 */
type Choice = {
  id: string;
  name: string;
  opened: string;
  member?: boolean;
  owner?: string;
};
const optStr = readers.opt(readers.str);

/**
 * Read a field of a record that the type of the record does not include.
 *
 * A debt keeps all its fields (note, recorded_by). But the type that the
 * engine gives for the debts of a pair names only some of the fields.
 *
 * @param x - The record.
 * @param k - The name of the field.
 * @returns The value of the field, or `undefined` if the record does not
 * have the field.
 */
const field = (x: Readonly<Record<string, unknown>>, k: string): unknown =>
  x[k];

/**
 * Give the name of a person: "You", or the name of the member.
 *
 * Tallybound keeps the name of a member after the member leaves (7a).
 *
 * @param d - The names of the members and your id.
 * @param id - The id of the person, or null.
 * @returns "You", the name of the member, or "A member" if there is no name.
 */
export const personName = (d: People, id: string | null): string =>
  id === d.me ? 'You' : (d.names[id ?? '']?.name ?? 'A member');
/**
 * Change "You" to "you", for a name that is not at the start of a sentence.
 *
 * @param s - A name from `personName`.
 * @returns "you" for "You", or the name with no change.
 */
const lower = (s: string) => (s === 'You' ? 'you' : s);
/**
 * Format an amount in its currency.
 *
 * @param n - The amount, in the smallest unit of the currency.
 * @param currency - The currency code.
 * @returns The amount as text, for example "₹1,500.00".
 */
const money = (n: number, currency: string) =>
  formatAmount(n, currency, minorUnits(currency));
/**
 * Write which person owes money to which person.
 *
 * Examples: "You owe Partner", "Partner owes you".
 *
 * @param d - The names of the members and your id.
 * @param owes - The id of the person who owes the money.
 * @param to - The id of the person who gets the money.
 * @returns The line.
 */
const owesLine = (d: People, owes: string | null, to: string | null) =>
  `${personName(d, owes)} ${owes === d.me ? 'owe' : 'owes'} ${lower(personName(d, to))}`;
/**
 * Find if you can change or delete a debt or a settling (5a).
 *
 * The person who recorded it, a person that it names, or an earner can change
 * or delete it. The scopes of your role must also let you do this.
 *
 * @param app - The app.
 * @param d - The names of the members and your id.
 * @param type - The type of the record: "debt" or "settle".
 * @param x - The debt or the settling.
 * @param action - The action: "update" or "delete".
 * @returns `true` if you can do this.
 */
const mayChange = (
  app: App,
  d: People,
  type: string,
  x: Readonly<Record<string, unknown>>,
  action: string
): boolean =>
  may(app, type, action) &&
  (isEarner(app) ||
    [x.paid_by, x.paid_for, x.paid_to, x.recorded_by].includes(d.me));

/**
 * Show "Between members" on the Books of a household (9a).
 *
 * The list has one part for each pair of members and currency. Each part shows
 * each debt and settling of the pair, oldest first.
 *
 * @param app - The app.
 * @param d - The debts between members, if they are loaded.
 * @param stickersOn - `true` if stickers are on.
 * @returns The list, or `nothing` if there are no debts or settlings.
 */
export function betweenMembers(
  app: App,
  d: Debts | undefined,
  stickersOn: boolean
): TemplateResult | typeof nothing {
  const pairs = (d?.pairs ?? []).filter(
    p => p.debts.length || p.settles.length
  );
  if (!d || !pairs.length) return nothing;
  return html`<h2 class="day">Between members${d.allSquare && stickersOn ? sticker('all_square', `debts-${app.current}`) : nothing}</h2>
    ${pairs.map(p => {
      const mine = [p.a, p.b].includes(d.me);
      const settle =
        p.amount && may(app, 'settle') && (mine || isEarner(app))
          ? html`<button class="pill" @click=${() => void settleSheet(app, d, p)}>Settle the debt</button>`
          : nothing;
      const rows: Row[] = [
        ...p.debts.map((x): Row => ({...x, type: 'debt'})),
        ...p.settles.map((x): Row => ({...x, type: 'settle'})),
      ].toSorted((x, y) =>
        x.date < y.date ? -1 : x.date > y.date ? 1 : x.seq - y.seq
      );
      return html`${
        p.amount
          ? html`<div class="owe"><p>${owesLine(d, p.owes, p.to)} <span class="amt">${money(p.amount, p.currency)}</span></p>${settle}</div>`
          : html`<div class="owe square"><p>${personName(d, p.a)} and ${lower(personName(d, p.b))} are square${p.currency !== app.workspace?.currency ? ` in ${currencyName(p.currency, true)}` : ''}</p></div>`
      }
        <div class="list">${rows.map(x => debtRow(app, d, x))}</div>`;
    })}`;
}

/**
 * Show a debt or a settling as a row below its pair.
 *
 * @param app - The app.
 * @param d - The debts between members.
 * @param x - The debt or the settling.
 * @returns The row, as a button that opens the debt or the settling.
 * @throws `Malformed` if the note of a debt is not text.
 */
function debtRow(app: App, d: Debts, x: Row): TemplateResult {
  const debt = x.type === 'debt';
  const what =
    x.type === 'debt'
      ? optStr(field(x, 'note'), 'note') || 'Paid for someone'
      : `${personName(d, x.paid_by)} settled with ${lower(personName(d, x.paid_to))}`;
  const meta =
    x.type === 'debt'
      ? `Paid by ${lower(personName(d, x.paid_by))} for ${lower(personName(d, x.paid_for))}, ${isoDay(x.date)}${x.settled ? '' : x.left < x.amount ? `. ${money(x.left, x.currency)} left to pay` : ''}`
      : `${x.transfer ? 'By transfer' : 'Outside tallybound'}, ${isoDay(x.date)}`;
  return html`<button class="item log-row" @click=${() => void (x.type === 'debt' ? debtSheet(app, x) : settledSheet(app, d, x))}>
    <span class="face ${x.paid_by === d.me ? 'me' : ''}">${personName(d, x.paid_by).charAt(0)}</span>
    <span><span class="what">${what}${x.type === 'debt' && x.settled ? html`<span class="stamp settled">Settled</span>` : nothing}</span><span class="meta">${meta}</span></span>
    <span class="amt ${debt ? '' : 'in'}">${money(x.amount, x.currency)}</span></button>`;
}

/**
 * Open the sheet "Paid for someone" (7a, 8a).
 *
 * The user selects who paid, and for which persons. The person who paid can
 * be in the list too, if the user wants. The part of that person is not owed.
 * The parts are equal, or the user types the amounts.
 *
 * With `e`, the sheet opens one debt. You can change its amount, date or note,
 * or delete it (5a).
 *
 * @param app - The app.
 * @param e - The debt to open, if there is one.
 */
export async function debtSheet(app: App, e?: DebtRec): Promise<void> {
  const d = await call('debts', app.current).catch(() => null);
  if (!d) return;
  if (e) {
    editDebt(app, d, e);
    return;
  }
  // Only the members at this time. A debt cannot name a person who left (7a).
  const members = d.members;
  const v: {
    amount: string;
    currency: string;
    paidBy: string;
    for: Set<string>;
    how: string;
    parts: Record<string, string>;
    date: string;
    note: string;
  } = {
    amount: '',
    currency: app.workspace?.currency ?? 'INR',
    paidBy: d.me,
    for: new Set(members.filter(m => m !== d.me)),
    how: 'even',
    parts: {},
    date: localDay(),
    note: '',
  };
  /**
   * Get the number of decimal places of the selected currency.
   *
   * @returns The number of decimal places.
   */
  const minor = () => minorUnits(v.currency);
  /**
   * Find the members that the debt is for, in the sequence of the list.
   *
   * @returns The ids of the members.
   */
  const chosen = () => members.filter(m => v.for.has(m));
  /**
   * Read the amount that the user typed.
   *
   * @returns The amount in the smallest unit, or 0 if it is not a number.
   */
  const total = () => parseAmount(v.amount, minor()) ?? 0;
  /**
   * Calculate the part of each selected person, in the sequence on the screen.
   *
   * If the parts are equal, the first persons in the list each get one more
   * smallest unit (6a).
   *
   * @returns The member and the amount of each part.
   */
  const parts = (): Array<{member: string; amount: number}> => {
    const c = chosen();
    if (v.how === 'even')
      return evenly(total(), c.length || 1)
        .slice(0, c.length)
        .map((amount, i) => ({member: c[i], amount}));
    return c.map(m => ({
      member: m,
      amount: parseAmount(v.parts[m] ?? '', minor()) ?? 0,
    }));
  };
  /**
   * Make an event handler that keeps the value of a field of the form.
   *
   * @param k - The name of the field.
   * @returns The handler for the input event.
   * @throws Malformed if the target of the event is not a form field.
   */
  const set = (k: 'amount' | 'date' | 'note') => (ev: Event) => {
    v[k] = readers.fieldValue(ev.target);
    app.requestUpdate();
  };
  /**
   * Add the debt when the user sends the form.
   *
   * @param ev - The `submit` event.
   */
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const t = total();
      if (!t || t <= 0)
        throw new Error(
          `Type the amount as a number, like ${typedAmount(150000, {currency: v.currency, minor: minor()})}`
        );
      const owed = parts().filter(p => p.member !== v.paidBy);
      if (!owed.length)
        throw new Error('Pick who it was for, other than whoever paid');
      if (
        v.how === 'amounts' &&
        parts().reduce((n, p) => n + p.amount, 0) !== t
      )
        throw new Error(
          `The total of the parts must be ${money(t, v.currency)}`
        );
      const note = v.note.trim();
      if (Array.from(note).length > NOTE_MAX)
        throw new Error(`Keep the note to ${NOTE_MAX} characters`);
      await call('addDebt', app.current, {
        paid_by: v.paidBy,
        parts: owed,
        currency: v.currency,
        date: v.date,
        note,
      });
      app.closeSheet();
    });
  };
  /**
   * Make the sheet.
   *
   * @returns The sheet.
   */
  const render = (): TemplateResult => {
    const t = total();
    const owed = t
      ? parts().filter(p => p.member !== v.paidBy && p.amount > 0)
      : [];
    return html`<h2 class="title small">Paid for someone</h2>
      <form @submit=${save} novalidate>
        <label class="amount-field"><span class="cur">${currencySymbol(v.currency)}</span>
          <input class="amt-big" inputmode="decimal" aria-label="Amount" .value=${v.amount} @input=${set('amount')} placeholder="0.00" autofocus></label>
        <p class="help">In ${currencyName(v.currency, true)}. <button type="button" class="link" @click=${() =>
          pickCurrency(
            app,
            c => {
              v.currency = c;
              app.openSheet(render);
            },
            () => app.openSheet(render)
          )}>Change</button></p>
        <h3 class="sub-h">Paid by</h3>
        <div class="seg" role="radiogroup" aria-label="Paid by">${members.map(
          m => html`<label><input type="radio" name="paid-by" .checked=${v.paidBy === m}
          @change=${() => {
            v.paidBy = m;
            app.requestUpdate();
          }}><span>${personName(d, m)}</span></label>`
        )}</div>
        <h3 class="sub-h">For</h3>
        <div class="chips" role="group" aria-label="For">${members.map(
          m => html`<label><input type="checkbox" .checked=${v.for.has(m)}
          @change=${(ev: Event) => {
            if (readers.elementOf(ev.target, HTMLInputElement).checked)
              v.for.add(m);
            else v.for.delete(m);
            app.requestUpdate();
          }}><span>${personName(d, m)}</span></label>`
        )}</div>
        <div class="seg" role="radiogroup" aria-label="How it is split">${[
          ['even', 'Evenly'],
          ['amounts', 'By amounts'],
        ].map(
          ([k, l]) => html`<label><input type="radio" name="split-how"
          .checked=${v.how === k} @change=${() => {
            v.how = k;
            app.requestUpdate();
          }}><span>${l}</span></label>`
        )}</div>
        ${
          v.how === 'amounts'
            ? html`<div class="group">${chosen().map(
                m => html`<label class="field"><span>${personName(d, m)}</span>
          <input class="amt-in" inputmode="decimal" aria-label=${`${personName(d, m)}'s part`} .value=${v.parts[m] ?? ''} @input=${(
            ev: Event
          ) => {
            v.parts[m] = readers.fieldValue(ev.target);
            app.requestUpdate();
          }}
            placeholder=${formatAmount(0, v.currency, minor())}></label>`
              )}</div>`
            : nothing
        }
        ${owed.length ? html`<div class="split">${owed.map(p => html`<div>${owesLine(d, p.member, v.paidBy)}<span class="amt">${money(p.amount, v.currency)}</span></div>`)}</div>` : nothing}
        ${v.for.has(v.paidBy) ? html`<p class="help">${personName(d, v.paidBy)}'s own part is not owed to anyone.</p>` : nothing}
        <div class="group">
          <label class="field"><span>When</span><input type="date" .value=${v.date} @input=${set('date')} required></label>
          <label class="field"><span>Note</span><input .value=${v.note} @input=${set('note')} placeholder="Concert tickets"></label>
        </div>
        <p class="help">Only in ${wsName(app.workspace)}: nobody's books change. Tallybound tells each member that it names.</p>
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online}>Save</button></div>
        ${app.online ? nothing : html`<p class="small-note">You are offline. You must have a connection to save a debt. Save this one when you are back.</p>`}
      </form>`;
  };
  app.openSheet(render);
}

/**
 * Open one debt, to change its amount, date or note, or to delete it (5a).
 *
 * @param app - The app.
 * @param d - The debts between members.
 * @param e - The debt.
 * @throws `Malformed` if the note of the debt is not text.
 */
function editDebt(app: App, d: Debts, e: DebtRec): void {
  const was = optStr(field(e, 'note'), 'note');
  const v: {amount: string; date: string; note: string} = {
    amount: typedAmount(e.amount, {
      currency: e.currency,
      minor: minorUnits(e.currency),
    }),
    date: e.date,
    note: was ?? '',
  };
  const can = mayChange(app, d, 'debt', e, 'update');
  /**
   * Make an event handler that keeps the value of a field of the form.
   *
   * @param k - The name of the field.
   * @returns The handler for the input event.
   * @throws Malformed if the target of the event is not a form field.
   */
  const set = (k: keyof typeof v) => (ev: Event) => {
    v[k] = readers.fieldValue(ev.target);
    app.requestUpdate();
  };
  /**
   * Record the changes to the debt when the user sends the form.
   *
   * The request has only the fields that changed. If no field changed, the
   * sheet closes and sends no request.
   *
   * @param ev - The `submit` event.
   */
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const units = parseAmount(v.amount, minorUnits(e.currency));
      if (!units || units <= 0) throw new Error('Type the amount as a number');
      const note = v.note.trim();
      const changes: wire.Fields = {};
      if (units !== e.amount) changes.amount = units;
      if (v.date !== e.date) changes.date = v.date;
      if (note !== (was ?? '')) changes.note = note;
      if (Object.keys(changes).length)
        await call('editDebt', app.current, e.id, changes);
      app.closeSheet();
    });
  };
  /**
   * Make the sheet.
   *
   * @returns The sheet.
   */
  const render =
    (): TemplateResult => html`<h2 class="title small">${owesLine(d, e.paid_for, e.paid_by)}</h2>
    <form @submit=${save} novalidate>
      <label class="amount-field"><span class="cur">${currencySymbol(e.currency)}</span>
        <input class="amt-big" inputmode="decimal" aria-label="Amount" .value=${v.amount} @input=${set('amount')} ?disabled=${!can}></label>
      <div class="group">
        <label class="field"><span>When</span><input type="date" .value=${v.date} @input=${set('date')} ?disabled=${!can}></label>
        <label class="field"><span>Note</span><input .value=${v.note} @input=${set('note')} ?disabled=${!can}></label>
      </div>
      <p class="small-note">Paid by ${lower(personName(d, e.paid_by))} for ${lower(personName(d, e.paid_for))}. ${e.settled ? 'Settled.' : e.left < e.amount ? `${money(e.left, e.currency)} left to pay.` : ''}${historyLink(app, 'debt', e.id)}</p>
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>${can ? 'Cancel' : 'Close'}</button>
        ${can ? html`<button class="pill" ?disabled=${app.busy || !app.online}>Save changes</button>` : nothing}</div>
      ${
        mayChange(app, d, 'debt', e, 'delete')
          ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() =>
              app.openSheet(
                () => html`<h2 class="title small">Delete this debt?</h2>
        <p>The amount owed between ${lower(personName(d, e.paid_by))} and ${lower(personName(d, e.paid_for))} changes to its earlier value. The Log keeps a row that shows who deleted it, and you can restore it from there.</p>${error(app.error)}
        <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(render)}>Keep it</button>
          <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() =>
            app.run(async () => {
              await call('deleteDebt', app.current, e.id);
              app.closeSheet();
            })}>Delete debt</button></div>`
              )}>Delete debt</button></p>`
          : nothing
      }
    </form>`;
  app.openSheet(render);
}

/**
 * Open the sheet "Settle up" for a pair of members (8a, 9b).
 *
 * A settling is a transfer between accounts in Home's books, in the currency
 * of the debt. Or it is outside Tallybound. A settling for less than the full
 * amount is a "part-payment". One side of a transfer is always an account of
 * Home itself.
 *
 * @param app - The app.
 * @param d - The debts between members.
 * @param p - The pair, with the amount that one member owes the other.
 */
export async function settleSheet(app: App, d: Debts, p: Pair): Promise<void> {
  const [own, theirs] = await Promise.all([
    call('accounts', app.current),
    call('memberAccounts', app.current),
  ]).catch((): [Result<'accounts'>, Result<'memberAccounts'>] => [[], []]);
  /**
   * Find if a transfer for this settling can use an account.
   *
   * The account must be open and in the currency of the debt. It must not be a
   * loan.
   *
   * @param a - The account.
   * @returns `true` if the transfer can use the account.
   */
  const fits = (a: {closed: boolean; currency: string; type?: string}) =>
    !a.closed &&
    a.currency === p.currency &&
    !(a.type !== undefined && LOAN_TYPES.includes(a.type));
  const accounts: Choice[] = [
    ...own.filter(fits).map(a => ({id: a.id, name: a.name, opened: a.opened})),
    ...theirs.filter(fits).map(a => ({...a, name: a.label, member: true})),
  ];
  const byId = new Map(accounts.map(a => [a.id, a]));
  /**
   * Find an account of a member that Home can use.
   *
   * @param u - The id of the member, or null.
   * @returns The id of the first such account, or `undefined` if there is none.
   */
  const ownedBy = (u: string | null) =>
    accounts.find(a => a.member && a.owner === u)?.id;
  /**
   * List the accounts that can get a transfer from an account.
   *
   * A transfer cannot go from the account of a member to the account of a
   * member.
   *
   * @param from - The id of the account that the money goes from.
   * @returns The accounts. The list does not include `from`.
   */
  const toList = (from: string) =>
    accounts.filter(
      a => a.id !== from && !(byId.get(from)?.member && a.member)
    );
  const transfer = accounts.length > 1;
  const v: {
    amount: string;
    how: string;
    from: string;
    to: string;
    date: string;
    note: string;
  } = {
    amount: typedAmount(p.amount, {currency: p.currency, minor: p.minor}),
    how: transfer ? 'transfer' : 'outside',
    from: ownedBy(p.owes) ?? accounts[0]?.id ?? '',
    to: '',
    date: localDay(),
    note: '',
  };
  v.to =
    toList(v.from).find(a => a.owner === p.to)?.id ??
    toList(v.from)[0]?.id ??
    '';
  /**
   * Make an event handler that keeps the value of a field of the form.
   *
   * When the "From" account changes, the handler also changes the "To" account
   * if a transfer to it is not possible.
   *
   * @param k - The name of the field.
   * @returns The handler for the input or change event.
   * @throws Malformed if the target of the event is not a form field.
   */
  const set =
    (k: 'amount' | 'from' | 'to' | 'date' | 'note') => (ev: Event) => {
      v[k] = readers.fieldValue(ev.target);
      if (k === 'from' && !toList(v.from).some(a => a.id === v.to))
        v.to = toList(v.from)[0]?.id ?? '';
      app.requestUpdate();
    };
  /**
   * Record the settling when the user sends the form.
   *
   * @param ev - The `submit` event.
   */
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const units = parseAmount(v.amount, p.minor);
      if (!units || units <= 0) throw new Error('Type the amount as a number');
      const viaTransfer = v.how === 'transfer';
      if (viaTransfer && (!v.from || !v.to))
        throw new Error('Pick both accounts');
      if (viaTransfer && v.date < (byId.get(v.from)?.opened ?? ''))
        throw new Error(
          `Pick a day from ${isoDay(byId.get(v.from)!.opened)}, when ${byId.get(v.from)!.name} starts`
        );
      await call('settleUp', app.current, {
        paid_by: readers.str(p.owes, 'owes'),
        paid_to: readers.str(p.to, 'to'),
        amount: units,
        currency: p.currency,
        date: v.date,
        note: v.note.trim(),
        ...(viaTransfer ? {from: v.from, to: v.to} : {}),
      });
      app.closeSheet();
    });
  };
  /**
   * Make the sheet.
   *
   * @returns The sheet.
   */
  const render = (): TemplateResult => {
    const units = parseAmount(v.amount, p.minor) ?? 0;
    return html`<h2 class="title small">Settle the debt with ${lower(personName(d, p.owes === d.me ? p.to : p.owes))}</h2>
    <form @submit=${save} novalidate>
      <label class="amount-field"><span class="cur">${currencySymbol(p.currency)}</span>
        <input class="amt-big" inputmode="decimal" aria-label="Amount" .value=${v.amount} @input=${set('amount')}></label>
      <p class="help">${owesLine(d, p.owes, p.to)} ${money(p.amount, p.currency)}.${units > 0 && units < p.amount ? ` A part-payment: ${money(p.amount - units, p.currency)} stays owed.` : ''}</p>
      ${
        transfer
          ? html`<div class="seg" role="radiogroup" aria-label="How">${[
              ['transfer', 'A transfer'],
              ['outside', 'Outside tallybound'],
            ].map(
              ([k, l]) => html`<label><input type="radio" name="settle-how"
        .checked=${v.how === k} @change=${() => {
          v.how = k;
          app.requestUpdate();
        }}><span>${l}</span></label>`
            )}</div>`
          : html`<p class="help">No two accounts in ${wsName(app.workspace)}'s books fit, so it is settled outside Tallybound.</p>`
      }
      <div class="group">
        ${
          v.how === 'transfer'
            ? html`<label class="field"><span>From</span><select @change=${set('from')}>${accounts.map(option(v.from))}</select></label>
          <label class="field"><span>To</span><select @change=${set('to')}>${toList(v.from).map(option(v.to))}</select></label>`
            : nothing
        }
        <label class="field"><span>When</span><input type="date" .value=${v.date} @input=${set('date')} required></label>
        <label class="field"><span>Note</span><input .value=${v.note} @input=${set('note')}></label>
      </div>
      ${v.how === 'transfer' ? html`<p class="help">Any account in ${wsName(app.workspace)}'s books: its own, or ones members let it use. Tallybound also records it as a transfer.</p>` : nothing}
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
        <button class="pill" ?disabled=${app.busy || !app.online}>Settle</button></div>
      ${app.online ? nothing : html`<p class="small-note">You are offline. You must have a connection to settle a debt.</p>`}
    </form>`;
  };
  app.openSheet(render);
}

/**
 * Make a function that shows an account as an `option` in a list.
 *
 * @param sel - The id of the selected account.
 * @returns A function that gives the `option` for an account.
 */
const option = (sel: string) => (a: Choice) =>
  html`<option value=${a.id} ?selected=${a.id === sel}>${a.name}</option>`;

/**
 * Open a settling from "Between members" (5a).
 *
 * The sheet shows the data of the settling and its history. It also lets you
 * delete the settling. The transfer of the settling stays.
 *
 * @param app - The app.
 * @param d - The debts between members.
 * @param s - The settling.
 * @throws `Malformed` if the note of the settling is not text.
 */
function settledSheet(app: App, d: Debts, s: SettleRec): void {
  const note = optStr(s.note, 'note');
  /**
   * Make the sheet.
   *
   * @returns The sheet.
   */
  const render =
    (): TemplateResult => html`<h2 class="title small">${personName(d, s.paid_by)} settled ${money(s.amount, s.currency)} with ${lower(personName(d, s.paid_to))}</h2>
    <p>${s.transfer ? 'By transfer' : 'Outside tallybound'}, on ${isoDay(s.date)}${note ? `. ${note}` : ''}.${historyLink(app, 'settle', s.id)}</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button></div>
    ${
      mayChange(app, d, 'settle', s, 'delete')
        ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() =>
            app.openSheet(
              () => html`<h2 class="title small">Delete this settling?</h2>
      <p>What it paid back is owed again.${s.transfer ? ' Its transfer stays in the Log. If the money did not move, delete that too.' : ''}</p>${error(app.error)}
      <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(render)}>Keep it</button>
        <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() =>
          app.run(async () => {
            await call('deleteSettle', app.current, s.id);
            app.closeSheet();
          })}>Delete settling</button></div>`
            )}>Delete settling</button></p>`
        : nothing
    }`;
  app.openSheet(render);
}

/**
 * A row of the Log for a debt or a settling. The type has only the fields
 * that the words of the row use.
 */
export type DebtLogRow = {
  type?: string;
  action?: string;
  fields?: Readonly<Record<string, unknown>> | null;
  parts?: ReadonlyArray<Readonly<Record<string, unknown>>>;
};

/**
 * Change the first letter of a name to a capital letter.
 *
 * @param s - The name.
 * @returns The name with a capital first letter.
 */
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Write the words of the Log for a debt or a settling.
 *
 * Debts that a person recorded together are one row (1a).
 *
 * @param r - The row of the Log.
 * @param who - A function that gives the name of a person from an id.
 * @param by - The name of the person who did the change.
 * @returns The `title` and the `meta` line of the row.
 * @throws `Malformed` if a field that names a person is not text.
 */
export function debtWords(
  r: DebtLogRow,
  who: (id: string) => string,
  by: string
): {title: string; meta: string} {
  const f = r.fields ?? {};
  /**
   * Read the id of a person in a field of the row.
   *
   * @param k - The name of the field.
   * @returns The id.
   * @throws `Malformed` if the field is not text.
   */
  const id = (k: string) => readers.str(f[k], k);
  const verb =
    r.action === 'create'
      ? 'added'
      : r.action === 'delete'
        ? 'deleted'
        : r.action === 'restore'
          ? 'restored'
          : 'changed';
  if (r.type === 'debt') {
    const fors = r.parts?.map(x =>
      who(readers.str(x.paid_for, 'paid_for'))
    ) ?? [who(id('paid_for'))];
    const list =
      fors.length > 1
        ? `${fors.slice(0, -1).join(', ')} and ${fors.at(-1)}`
        : fors[0];
    return {
      title: optStr(f.note, 'note') || 'Paid for someone',
      meta: `${cap(who(id('paid_by')))} paid for ${list}. Debt, ${verb} by ${by}`,
    };
  }
  return {
    title: `${cap(who(id('paid_by')))} settled with ${who(id('paid_to'))}`,
    meta: `${f.transfer ? 'By transfer' : 'Outside tallybound'}. Settling, ${verb} by ${by}`,
  };
}
