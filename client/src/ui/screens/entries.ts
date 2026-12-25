// The entries. This file holds the Add list. It also holds the sheets that
// add, change and delete a transfer or income (build.md, Step 2). These sheets
// need a connection. The spends, refunds and moves are in budget.ts.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../ironbank.ts';
import type * as wire from '../../wire.ts';
import {
  type ByWhom,
  byLine,
  call,
  changedFields,
  error,
  offline,
} from '../util.ts';
import {INCOME_KINDS, inMain, isoDay, localDay, wsName} from '../words.ts';
import {
  currencyName,
  currencySymbol,
  formatAmount,
  minorUnits,
  parseAmount,
  typedAmount,
} from '../../money.ts';
import {LOAN_TYPES, NOTE_MAX, needsMain, needsSecond} from '../../content.ts';
import {moveSheet, spendSheet} from './budget.ts';
import {allows} from '../../rules.ts';
import {emiSheet} from './emis.ts';
import {debtSheet} from './debts.ts';
import {historyLink} from './history.ts';
import {newRepeat, repeatRows, saveRepeating} from './repeat.ts';
import {tagField, tagsToSave, usedTags} from '../tags.ts';
import * as readers from '../../check.ts';

/**
 * An entry that the user opened to change it.
 *
 * The entry is as the Log, the page of an account, or the screen that
 * reconciles an account has it. The code reads its fields where it uses them.
 */
export type OpenedEntry = Readonly<Record<string, unknown>> & {id: string};
/** The account that an entry starts from: its ID and its currency. */
export type Preset = {id: string; currency: string; minor: number};
/** The account that the Add list starts from, on the page of the account. */
export type AddFrom = Preset & {closed: boolean; type: string};
/**
 * An account, as the sheet for a transfer or income shows it in a list.
 *
 * It is an account of Home, or an account of a member that Home can use.
 */
type Pickable = {
  id: string;
  name: string;
  currency: string;
  minor: number;
  opened: string;
  closed: boolean;
  type?: string;
  member?: boolean;
  stopped?: boolean;
  mine?: boolean;
  ownerName?: string | null;
  itemName?: string;
};
/** The values in the form of the sheet for a transfer or income. */
type EntryForm = {
  amount: string;
  from: string;
  to: string;
  account: string;
  amountTo: string;
  kind: string;
  whose: string | null | undefined;
  date: string;
  note: string;
  head: string | null;
  amountMain: string;
  tags: string[];
  tagText: string;
};
const optText = readers.opt(readers.nullable(readers.str));
const optNum = readers.opt(readers.num);

/**
 * Read from an entry the person who made it, and the time.
 *
 * @param e - The entry.
 * @returns The parts of its byline.
 * @throws Malformed if a field has an incorrect type.
 */
const byWhom = (e: OpenedEntry): ByWhom => ({
  by: optText(e.by, 'by'),
  byName: optText(e.byName, 'byName'),
  byIsUsername: readers.opt(readers.bool)(e.byIsUsername, 'byIsUsername'),
  at: readers.opt(readers.nullable(readers.num))(e.at, 'at'),
});

/**
 * Make a function that shows an account as an option in a list.
 *
 * @param selected - The ID of the selected account.
 * @returns The function that makes the option for an account.
 */
const option = (selected: string) => (a: {id: string; name: string}) =>
  html`<option value=${a.id} ?selected=${a.id === selected}>${a.name}</option>`;
/**
 * Make the disabled first option of a list that has no selection yet.
 *
 * @param id - The ID of the selected account, or "" if there is no selection.
 * @returns The option, or `nothing` after the user selects an account.
 */
const pick = (id: string) =>
  id === ''
    ? html`<option value="" selected disabled>Pick an account</option>`
    : nothing;

/**
 * Tell if the role of the user lets the user write an item in this workspace.
 *
 * @param app - The app.
 * @param type - The type of the item, for example "spend".
 * @param action - The action, for example "create" or "delete".
 * @returns True if the role lets the user do the action.
 * @throws Malformed if a field has an incorrect type.
 */
export const may = (app: App, type: string, action = 'create'): boolean =>
  allows(
    new Set(readers.listOf(app.workspace?.scopes ?? [], readers.str)),
    type,
    action
  ); // The test of the rules (review C.2.1).
/**
 * Tell if the user has the earner preset.
 *
 * An earner manages the members. The rules use the role for this, not the
 * scope.
 *
 * @param app - The app.
 * @returns True if the user is an earner in this workspace.
 */
export const isEarner = (app: App): boolean => app.workspace?.role === 'earner';
/**
 * Tell if the user can add an entry of a kind, or an account.
 *
 * @param app - The app.
 * @returns True if the user can add one of them.
 */
export const mayAdd = (app: App): boolean =>
  ['spend', 'refund', 'move', 'transfer', 'income', 'account'].some(t =>
    may(app, t)
  );
/**
 * Give the label of the Add button.
 *
 * The label is "Add spend" for a user who can record spends.
 *
 * @param app - The app.
 * @returns "Add spend" or "Add".
 */
export const addLabel = (app: App): string =>
  may(app, 'spend') ? 'Add spend' : 'Add';
/**
 * Give the ID of the user as the engine writes IDs: hex, without dashes.
 *
 * @param app - The app.
 * @returns The ID, or `null` if the app does not have it.
 * @throws Malformed if a field has an incorrect type.
 */
export const meHex = (app: App): string | null =>
  readers.opt(readers.str)(app.me?.userId)?.replaceAll('-', '') ?? null;

/**
 * Open the Add list.
 *
 * The user opens it with Add, or with N on a laptop. The list shows each kind
 * that the role of the user can add. The item for an account is last. From the
 * page of an account, the list fills in that account.
 *
 * @param app - The app.
 * @param addAccount - The function that opens the sheet for a new account.
 * @param account - The account of the page, if the list opens from it.
 */
export function addList(
  app: App,
  addAccount: () => void,
  account?: AddFrom
): void {
  // Loans wait for EMIs (14b).
  const spendable =
    !account || (!account.closed && !LOAN_TYPES.includes(account.type));
  app.openSheet(
    () => html`<h2 class="title small">Add</h2>
    <div class="list kinds">
      ${
        may(app, 'spend') && spendable
          ? html`<button class="item" @click=${() => void spendSheet(app, 'spend', undefined, {account: account?.id})}><span class="ico neutral"><ib-icon name="cart"></ib-icon></span>
        <span><span class="what">Spend</span><span class="meta">Money out, from a budget head: shopping, bills, fees and interest charged</span></span><span></span></button>`
          : nothing
      }
      ${
        may(app, 'refund') && spendable
          ? html`<button class="item" @click=${() => void spendSheet(app, 'refund', undefined, {account: account?.id})}><span class="ico neutral"><ib-icon name="in"></ib-icon></span>
        <span><span class="what">Refund</span><span class="meta">Money back to a budget head: a return, or cashback</span></span><span></span></button>`
          : nothing
      }
      ${
        may(app, 'move') && !account
          ? html`<button class="item" @click=${() => void moveSheet(app)}><span class="ico neutral"><ib-icon name="swap"></ib-icon></span>
        <span><span class="what">Move between budget heads</span><span class="meta">Give a head more, or take some back</span></span><span></span></button>`
          : nothing
      }
      ${
        may(app, 'transfer')
          ? html`<button class="item" @click=${() => entrySheet(app, 'transfer', undefined, account)}><span class="ico neutral"><ib-icon name="swap"></ib-icon></span>
        <span><span class="what">Transfer</span><span class="meta">Between two of ${wsName(app.workspace)}'s accounts: a payment to the card, cash from an ATM</span></span><span></span></button>`
          : nothing
      }
      ${
        may(app, 'debt') && !account && app.workspace?.kind === 'household'
          ? html`<button class="item" @click=${() => void debtSheet(app)}><span class="ico neutral"><ib-icon name="cash"></ib-icon></span>
        <span><span class="what">Paid for someone</span><span class="meta">One of you paid for another, outside the budget: a haircut, tickets, money lent</span></span><span></span></button>`
          : nothing
      }
      ${
        may(app, 'income')
          ? html`<button class="item" @click=${() => entrySheet(app, 'income', undefined, account)}><span class="ico neutral"><ib-icon name="in"></ib-icon></span>
        <span><span class="what">Income</span><span class="meta">Salary, interest the bank credited, or a gain when an investment pays out</span></span><span></span></button>`
          : nothing
      }
      ${
        may(app, 'account') && !account
          ? html`<button class="item" @click=${() => addAccount()}><span class="ico neutral"><ib-icon name="bank"></ib-icon></span>
        <span><span class="what">Account</span><span class="meta">A new place money sits, or a loan</span></span><span></span></button>`
          : nothing
      }
    </div>
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button></div>`
  );
}

/**
 * Give the later of two days.
 *
 * @param x - A day, as "YYYY-MM-DD".
 * @param y - A day, as "YYYY-MM-DD".
 * @returns The later day.
 */
const later = (x: string, y: string) => (x > y ? x : y);

/**
 * A transfer for a long-term budget head (build.md, Long-term money).
 *
 * It holds the ID and the name of the budget head, and the accounts that can
 * hold its money. It also holds the values that Record transfer fills in. If a
 * side is not there, the sheet asks for it (6a, 7b).
 */
export type ForHead = {
  head: string;
  name: string;
  accounts: ReadonlyArray<{id: string}>;
  amount?: number;
  currency?: string;
  minor?: number;
  from?: string | null;
  to?: string | null;
};
/**
 * Open the sheet for a transfer or income.
 *
 * The sheet adds a new entry (no `e`). Or it changes an entry that the user
 * opened (`e` with `byName`, as the Log and the page of an account have it).
 *
 * @param app - The app.
 * @param type - "transfer" or "income".
 * @param e - The entry to change, or `undefined` for a new entry.
 * @param preset - The account that the entry starts from. With `into`, it is
 *   the account that the entry goes to (a part-payment into a loan).
 * @param into - True if `preset` is the account that the entry goes to.
 * @param forHead - The transfer for a long-term budget head, if there is one.
 * @param confirm - A waiting occurrence to change before the user confirms it
 *   (5a): its ID and its entry.
 * @param amount - The amount to fill in, in the currency of the preset account.
 * @throws Malformed if a field has an incorrect type.
 */
export async function entrySheet(
  app: App,
  type: string,
  e?: OpenedEntry,
  preset?: Preset,
  into = false,
  forHead?: ForHead,
  confirm?: {id: string; entry: Readonly<Record<string, unknown>>},
  amount?: number
): Promise<void> {
  const household = app.workspace?.kind === 'household';
  const none: [
    Result<'accounts'>,
    Result<'members'>,
    Result<'memberAccounts'>,
  ] = [[], [], []];
  const [own, members, shared] = await Promise.all([
    call('accounts', app.current),
    household && type === 'income'
      ? call('members', app.current)
      : Promise.resolve(none[1]),
    household && type === 'transfer'
      ? call('memberAccounts', app.current)
      : Promise.resolve(none[2]),
  ]).catch(() => none);
  const all: Pickable[] = [
    ...own.map(a => ({
      id: a.id,
      name: a.name,
      currency: a.currency,
      minor: a.minor,
      opened: a.opened,
      closed: a.closed,
      type: a.type,
    })),
    ...shared.map(m => ({...m, name: m.label, itemName: m.name})),
  ]; // The accounts of members, with the names that Home gives them.
  const open = own.filter(a => !a.closed);
  /**
   * Find an account by its ID.
   *
   * @param id - The ID of the account.
   * @returns The account, or `undefined` if the list does not have it.
   */
  const byId = (id: unknown) => all.find(a => a.id === id);
  const me = meHex(app);
  const transfer = type === 'transfer';
  const first =
    (into ? open.find(a => a.id !== preset?.id)?.id : preset?.id) ??
    open[0]?.id ??
    '';
  const amountTo = optNum(e?.amount_to, 'amount_to');
  const v: EntryForm = e
    ? {
        amount: typedAmount(
          readers.num(e.amount, 'amount'),
          byId(transfer ? e.from : e.account) ?? {currency: 'XXX', minor: 2}
        ),
        from: optText(e.from, 'from') ?? '',
        to: optText(e.to, 'to') ?? '',
        account: optText(e.account, 'account') ?? '',
        amountTo: amountTo ? typedAmount(amountTo, byId(e.to)!) : '',
        kind: optText(e.kind, 'kind') ?? '',
        whose: optText(e.whose, 'whose'),
        date: readers.str(e.date, 'date'),
        note: optText(e.note, 'note') ?? '',
        head: null,
        amountMain: '',
        tags: [],
        tagText: '',
      }
    : {
        amount: '',
        from: first,
        to:
          (into
            ? preset?.id
            : (open.find(a => a.id !== first)?.id ?? open[0]?.id)) ?? '',
        account: first,
        amountTo: '',
        kind: 'salary',
        whose: me,
        date: localDay(),
        note: '',
        head: null,
        amountMain: '',
        tags: [],
        tagText: '',
      };
  // The amount is in the currency of the preset account (to pay a card, 6a).
  if (amount && !e && preset) v.amount = typedAmount(amount, preset);
  if (forHead && !e)
    Object.assign(v, {
      from: forHead.from ?? '',
      to: forHead.to ?? '',
      amount: forHead.amount
        ? typedAmount(forHead.amount, {
            currency: forHead.currency!,
            minor: forHead.minor!,
          })
        : '',
    });
  // A waiting occurrence, to change before the user confirms it (5a).
  const c = confirm?.entry;
  const cAccount = c && byId(transfer ? c.from : c.account);
  if (c && cAccount) {
    const cTo = optNum(c.amount_to, 'amount_to');
    Object.assign(v, {
      amount: typedAmount(readers.num(c.amount, 'amount'), cAccount),
      from: optText(c.from, 'from') ?? '',
      to: optText(c.to, 'to') ?? '',
      account: optText(c.account, 'account') ?? '',
      kind: optText(c.kind, 'kind') ?? v.kind,
      whose: optText(c.whose, 'whose') ?? v.whose,
      date: readers.str(c.date, 'date'),
      note: optText(c.note, 'note') ?? '',
      amountTo: cTo && byId(c.to) ? typedAmount(cTo, byId(c.to)!) : '',
    });
  }
  const rep = newRepeat();
  // The budget head stays when someone changes the entry. But only the Record
  // transfer of an earner sets it (8a).
  v.head = forHead?.head ?? optText(e?.head, 'head') ?? null;
  const headName = forHead?.name ?? optText(e?.headName, 'headName') ?? null;
  // It is possible that a transfer into a loan taken, or out of a loan given,
  // was an EMI (10a).
  const loanSide =
    transfer && e
      ? [byId(e.to), byId(e.from)].find(
          (a, i) =>
            a?.type === (i === 0 ? 'loan_taken' : 'loan_given') && !a.closed
        )
      : undefined;
  const wasEmi =
    loanSide && may(app, 'emi') && may(app, 'transfer', 'delete')
      ? loanSide
      : undefined;
  /**
   * Make the event handler that keeps the value of a field.
   *
   * @param k - The name of the field.
   * @returns The event handler.
   * @throws Malformed if the target of the event is not a form field.
   */
  const set =
    (
      k:
        | 'amount'
        | 'from'
        | 'to'
        | 'account'
        | 'amountTo'
        | 'whose'
        | 'date'
        | 'note'
        | 'amountMain'
    ) =>
    (ev: Event) => {
      v[k] = readers.fieldValue(ev.target);
      // The two sides cannot both be accounts of members. Thus the other side
      // changes back to an account of Home.
      const other = k === 'from' ? 'to' : k === 'to' ? 'from' : null;
      if (other && byId(v[k])?.member && byId(v[other])?.member)
        v[other] = open[0]?.id ?? '';
      app.requestUpdate();
    };
  const words = transfer ? 'transfer' : 'income';
  // Income into an account in a currency that is not the main currency also
  // gives its amount in the main currency (build.md, Income).
  const main = readers.opt(readers.str)(app.workspace?.currency);
  /**
   * Tell if the entry must also give its amount in the main currency.
   *
   * A transfer with no side in the main currency gives its amount in the main
   * currency (version 24, 16a).
   *
   * @param a - The account that the money goes out of, or for income, the
   *   account that it goes into.
   * @param b - The account that the money goes into, for a transfer.
   * @returns True if the entry needs the amount in the main currency.
   */
  const needMain = (a?: Pickable, b?: Pickable | null) =>
    !!a &&
    needsMain(a.currency, main) &&
    (!transfer || (!!b && needsMain(b.currency, main)));
  const amountMain = optNum(e?.amount_main, 'amount_main');
  v.amountMain =
    amountMain && main
      ? typedAmount(amountMain, {currency: main, minor: minorUnits(main)})
      : '';
  Object.assign(v, {
    tags: [
      ...readers.listOf(e?.tags ?? confirm?.entry?.tags ?? [], readers.str),
    ],
    tagText: '',
  });
  const used = await usedTags(app);
  /**
   * Check the form, and then add, change or confirm the entry.
   *
   * @param ev - The submit event.
   */
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const out = byId(transfer ? v.from : v.account);
      const dest = transfer ? byId(v.to) : null;
      if (transfer && (!out || !dest || v.from === v.to))
        throw new Error('Pick two different accounts');
      if (
        transfer &&
        forHead &&
        ![v.from, v.to].some(id => forHead.accounts.some(a => a.id === id))
      )
        throw new Error(
          `Pick an account that can hold ${forHead.name}'s money: in its currency, not a card or a loan`
        );
      if (!out) throw new Error('Pick an account');
      const units = parseAmount(v.amount, out.minor);
      if (!units || units <= 0)
        throw new Error(
          `Type the amount as a number, like ${typedAmount(150000, out)}`
        );
      const two = transfer && needsSecond(dest!.currency, out.currency);
      const unitsTo = two ? parseAmount(v.amountTo, dest!.minor) : null;
      if (two && (!unitsTo || unitsTo <= 0))
        throw new Error('Type both amounts');
      for (const a of [out, dest].filter((x): x is Pickable => !!x))
        if (v.date < a.opened)
          throw new Error(
            `Pick a day from ${isoDay(a.opened)}, when ${a.name} starts`
          );
      const note = v.note.trim();
      if (Array.from(note).length > NOTE_MAX)
        throw new Error(`Keep the note to ${NOTE_MAX} characters`);
      const whose = v.whose ?? me;
      const fields: wire.Fields = transfer
        ? {
            from: v.from,
            to: v.to,
            amount: units,
            date: v.date,
            ...(two && unitsTo
              ? {amount_to: unitsTo}
              : e?.amount_to
                ? {amount_to: 0}
                : {}),
          }
        : {
            account: v.account,
            amount: units,
            kind: v.kind,
            ...(whose === null ? {} : {whose}),
            date: v.date,
          };
      if (needMain(out, dest)) {
        const n = parseAmount(v.amountMain, minorUnits(main!));
        // A transfer from before version 24 can stay without this amount while
        // its accounts do not change.
        const optional =
          transfer &&
          e &&
          !['from', 'to'].some(k => k in changedFields(fields, e));
        if (n && n > 0) fields.amount_main = n;
        else if (!optional)
          throw new Error(`Add its amount in ${currencyName(main!, true)}`);
      } else if (e?.amount_main) fields.amount_main = 0;
      Object.assign(fields, tagsToSave(v, e && {tags: e.tags}));
      if (note || e?.note) fields.note = note;
      if (transfer && v.head && v.head !== e?.head) fields.head = v.head;
      if (e) {
        const changed = changedFields(fields, e);
        if (Object.keys(changed).length)
          await call('editEntry', app.current, type, e.id, changed);
      } else if (confirm)
        await call('confirmDue', app.current, confirm.id, fields);
      else if (rep.on) await saveRepeating(app, type, fields, rep);
      else await call('addEntry', app.current, type, fields);
      app.closeSheet();
    });
  };
  /**
   * Find the accounts that a list of accounts shows.
   *
   * The accounts of members are in a group of their own. Two accounts of
   * members are never the two sides of one entry. Thus one side is always an
   * account of Home.
   *
   * @param selected - The ID of the selected account.
   * @param other - The ID of the account on the other side, for a transfer.
   * @returns The accounts of Home (`mine`) and the accounts of members
   *   (`theirs`).
   */
  const offered = (selected: string, other?: string) => ({
    mine: open.concat(e ? own.filter(a => a.closed && a.id === selected) : []),
    theirs: byId(other ?? '')?.member
      ? []
      : all.filter(a => a.member && (!a.closed || a.id === selected)),
  });
  /**
   * Make the options of a list of accounts.
   *
   * @param selected - The ID of the selected account.
   * @param other - The ID of the account on the other side, for a transfer.
   * @returns The options. They are in two groups if the list has accounts of
   *   members.
   */
  const options = (selected: string, other?: string) => {
    const {mine, theirs} = offered(selected, other);
    return theirs.length
      ? html`<optgroup label="${wsName(app.workspace)}'s accounts">${mine.map(option(selected))}</optgroup><optgroup label="Members' accounts">${theirs.map(option(selected))}</optgroup>`
      : mine.map(option(selected));
  };
  const sides: Array<['from' | 'to', 'from' | 'to']> = [
    ['from', 'to'],
    ['to', 'from'],
  ];
  /**
   * Show the sheet.
   *
   * @returns The sheet.
   */
  const render = (): TemplateResult => {
    // The selection is always an account that the list shows. If the list of
    // a side does not show its selection, the side gets its first option.
    if (transfer)
      for (const [k, other] of sides) {
        const {mine, theirs} = offered(v[k], v[other]);
        // The sheet asks the user to select it (6a, 7b).
        if (v[k] === '' && forHead) continue;
        if (![...mine, ...theirs].some(a => a.id === v[k]))
          v[k] = mine[0]?.id ?? '';
      }
    const out = byId(transfer ? v.from : v.account);
    const dest = transfer ? byId(v.to) : null;
    const two = !!(out && dest && needsSecond(out.currency, dest.currency));
    const min = [out, dest]
      .filter((x): x is Pickable => !!x)
      .map(a => a.opened)
      .reduce(later, '');
    const by = e?.by ? (e.by === me ? 'you' : (e.byName ?? 'someone')) : null;
    // An entry with an account of a member that Home could use before, but
    // cannot use now, does not change (4a).
    const locked = e ? [out, dest].find(a => a?.member && a.closed) : undefined;
    const home = wsName(app.workspace);
    const lockedWhy = !locked
      ? ''
      : !locked.stopped
        ? `${locked.ownerName ?? 'Its owner'} isn't in ${home} any more`
        : locked.mine
          ? `You stopped letting ${home} use your ${locked.itemName}`
          : `${locked.ownerName ?? 'Its owner'} stopped letting ${home} use their ${locked.itemName}`;
    return html`<h2 class="title small">${locked ? 'Transfer' : e ? `Edit ${words}` : transfer ? 'Transfer' : 'Income'}</h2>
      <form @submit=${save} novalidate><fieldset class="bare" ?disabled=${!!locked}>
        <label class="amount-field"><span class="cur">${transfer ? '' : '+'}${out ? currencySymbol(out.currency) : ''}</span>
          <input class="amt-big" inputmode="decimal" aria-label=${two ? `Out of ${out.name}` : 'Amount'} .value=${v.amount} @input=${set('amount')} placeholder="0.00" ?autofocus=${!e}></label>
        ${
          transfer
            ? nothing
            : html`<div class="chips" role="radiogroup" aria-label="Kind">${INCOME_KINDS.map(
                ([key, label]) =>
                  html`<label><input type="radio" name="kind" .checked=${v.kind === key} @change=${() => {
                    v.kind = key;
                    app.requestUpdate();
                  }}><span>${label}</span></label>`
              )}</div>`
        }
        <div class="group">
          ${
            transfer
              ? html`<label class="field"><span>From</span><select @change=${set('from')}>${pick(v.from)}${options(v.from, v.to)}</select></label>
              <label class="field"><span>To</span><select @change=${set('to')}>${pick(v.to)}${options(v.to, v.from)}</select></label>
              ${two ? html`<label class="field"><span>Into ${dest.name}</span><input class="amt-in" inputmode="decimal" .value=${v.amountTo} @input=${set('amountTo')} placeholder=${formatAmount(0, dest.currency, dest.minor)}></label>` : nothing}
              ${
                needMain(out, dest)
                  ? html`<label class="field"><span>${inMain(main!)}</span><input class="amt-in" inputmode="decimal" .value=${v.amountMain} @input=${set('amountMain')}
                placeholder=${formatAmount(0, main!, minorUnits(main!))}></label>`
                  : nothing
              }`
              : html`<label class="field"><span>Into</span><select @change=${set('account')}>${options(v.account)}</select></label>
              ${
                needMain(out)
                  ? html`<label class="field"><span>${inMain(main!)}</span><input class="amt-in" inputmode="decimal" .value=${v.amountMain} @input=${set('amountMain')}
                placeholder=${formatAmount(0, main!, minorUnits(main!))}></label>`
                  : nothing
              }
              ${
                members.length > 1
                  ? html`<label class="field"><span>Whose</span><select @change=${set('whose')}>${members.map(
                      m =>
                        html`<option value=${m.userId} ?selected=${m.userId === v.whose}>${m.me ? 'Yours' : `${m.name ?? 'A member'}${m.nameIsUsername && m.name ? ' (username)' : ''}`}</option>`
                    )}</select></label>`
                  : nothing
              }`
          }
          <label class="field"><span>When</span><input type="date" .value=${v.date} min=${min || nothing} @input=${set('date')} required></label>
          <label class="field"><span>Note</span><input .value=${v.note} @input=${set('note')}></label>
          ${!e && !confirm && !forHead && may(app, 'rule') ? repeatRows(app, rep, v.date) : nothing}
        </div>${tagField(app, v, used)}</fieldset>
        ${two ? html`<p class="help">The accounts are in different currencies, so ironbank asks for both amounts.</p>` : nothing}
        ${transfer && v.head && headName ? html`<p class="help">For ${headName}</p>` : nothing}
        ${e && by ? html`<p class="help">${byLine('Added by', byWhom(e), me)}.${e.unsent ? nothing : historyLink(app, type, e.id)}</p>` : transfer ? html`<p class="help">Transfer, not spend</p>` : nothing}
        ${app.online ? nothing : html`<p class="help">${transfer ? 'You are offline. You must have a connection to save a transfer. Save this one when you are back.' : 'You are offline. You must have a connection to save income. Save it when you are back.'}</p>`}
        ${locked ? html`<p class="help">${lockedWhy}, so this transfer cannot change.</p>` : nothing}
        ${error(app.error)}
        ${
          locked
            ? html`<div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Close</button></div>`
            : html`<div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online}>${e ? 'Save changes' : transfer ? 'Save transfer' : 'Save income'}</button></div>`
        }
        ${
          e && !locked && (may(app, type, 'delete') || wasEmi)
            ? html`<p class="foot-links">${wasEmi ? html`<button type="button" class="link" @click=${() => void emiSheet(app, wasEmi.id, {transfer: e})}>This was an EMI</button>` : nothing}
          ${may(app, type, 'delete') ? html`<button type="button" class="link danger" @click=${() => deleteSheet(app, type, e, render)}>Delete ${words}</button>` : nothing}</p>`
            : nothing
        }
      </form>`;
  };
  app.openSheet(render);
}

/**
 * Open the sheet that deletes a transfer or income.
 *
 * @param app - The app.
 * @param type - "transfer" or "income".
 * @param e - The entry.
 * @param back - The function that shows the sheet to go back to.
 */
function deleteSheet(
  app: App,
  type: string,
  e: {id: string},
  back: () => TemplateResult
): void {
  const transfer = type === 'transfer';
  /**
   * Delete the entry, and then close the sheet.
   *
   * @returns The result of `app.run`.
   */
  const remove = () =>
    app.run(async () => {
      await call('deleteEntry', app.current, type, e.id);
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">Delete this ${transfer ? 'transfer' : 'income'}?</h2>
    <p>${transfer ? "Both accounts' balances change back." : "Its account's balance changes back."} The Log keeps a row that shows who deleted it.</p>
    ${offline(app, transfer ? 'delete a transfer' : 'delete income')}
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(back)}>Keep it</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${remove}>Delete ${transfer ? 'transfer' : 'income'}</button></div>`
  );
}
