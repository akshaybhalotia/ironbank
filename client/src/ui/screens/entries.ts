// Entries: the Add list, and adding, editing and deleting a transfer or income (build.md, Step 2), which need a connection.
// Spends, refunds and moves are in budget.ts.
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
 * An entry opened to change, as the Log, an account's page or a reconcile has it. Its fields are read where they're
 * used.
 */
export type OpenedEntry = Readonly<Record<string, unknown>> & {id: string};
/** An account an entry starts from: its id and currency. */
export type Preset = {id: string; currency: string; minor: number};
/** An account Add starts from, on its page. */
export type AddFrom = Preset & {closed: boolean; type: string};
/** An account as the transfer and income sheet offers it: Home's own, or a member's that Home may use. */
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
/** What the transfer and income sheet's form holds. */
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
 * Who made an entry and when, read from it.
 *
 * @param e - The entry.
 * @returns Its by-line's parts.
 */
const byWhom = (e: OpenedEntry): ByWhom => ({
  by: optText(e.by, 'by'),
  byName: optText(e.byName, 'byName'),
  byIsUsername: readers.opt(readers.bool)(e.byIsUsername, 'byIsUsername'),
  at: readers.opt(readers.nullable(readers.num))(e.at, 'at'),
});

/**
 * An account as an option in a list.
 *
 * @param selected - The id of the account that's chosen.
 * @returns The option for an account.
 */
const option = (selected: string) => (a: {id: string; name: string}) =>
  html`<option value=${a.id} ?selected=${a.id === selected}>${a.name}</option>`;
/**
 * The disabled first option of a list where nothing's picked yet.
 *
 * @param id - What's picked.
 * @returns The option, or nothing once something is picked.
 */
const pick = (id: string) =>
  id === ''
    ? html`<option value="" selected disabled>Pick an account</option>`
    : nothing;

// What this user's role lets them write here.
export const may = (app: App, type: string, action = 'create'): boolean =>
  allows(
    new Set(readers.listOf(app.workspace?.scopes ?? [], readers.str)),
    type,
    action
  ); // the rules' own test (review C.2.1)
// The earner preset: it manages members, which the rules decide by role, not scope.
export const isEarner = (app: App): boolean => app.workspace?.role === 'earner';
export const mayAdd = (app: App): boolean =>
  ['spend', 'refund', 'move', 'transfer', 'income', 'account'].some(t =>
    may(app, t)
  );
// The Add button: Add spend for anyone who records spends.
export const addLabel = (app: App): string =>
  may(app, 'spend') ? 'Add spend' : 'Add';
// This user's id as the engine writes ids: hex, no dashes.
export const meHex = (app: App): string | null =>
  readers.opt(readers.str)(app.me?.userId)?.replaceAll('-', '') ?? null;

// Add, or N on a laptop: every kind this role may add, the account itself last. From an account's page, with it filled in.
export function addList(
  app: App,
  addAccount: () => void,
  account?: AddFrom
): void {
  const spendable =
    !account || (!account.closed && !LOAN_TYPES.includes(account.type)); // loans wait for EMIs (14b)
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
        <span><span class="what">Transfer</span><span class="meta">Between two of ${wsName(app.workspace)}'s accounts: paying the card, cash from an ATM</span></span><span></span></button>`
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

const later = (x: string, y: string) => (x > y ? x : y);

// A transfer or income: added (no e), or opened to edit (e with byName, as the Log and an account's page have it).
// `preset`: the account it starts from, or with `into`, the one it goes to (a part-payment into a loan).
// `forHead`: a transfer for a long-term head (build.md, Long-term money): its id and name, the accounts that can hold it,
// and what Record transfer fills in; a side left out is asked for (6a, 7b).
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
  ]; // members' accounts by what Home calls them
  const open = own.filter(a => !a.closed);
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
  if (amount && !e && preset) v.amount = typedAmount(amount, preset); // in the preset account's currency (paying a card, 6a)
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
  const c = confirm?.entry; // a waiting occurrence, to change before confirming (5a)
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
  v.head = forHead?.head ?? optText(e?.head, 'head') ?? null; // kept when someone edits it, though only earners' Record transfer sets it (8a)
  const headName = forHead?.name ?? optText(e?.headName, 'headName') ?? null;
  // A transfer into a loan taken, or out of a loan given, may have been an EMI (10a).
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
      v[k] = readers.elementOf(ev.target, HTMLInputElement).value;
      // Two members' accounts can't face each other: the other side goes back to one of Home's own.
      const other = k === 'from' ? 'to' : k === 'to' ? 'from' : null;
      if (other && byId(v[k])?.member && byId(v[other])?.member)
        v[other] = open[0]?.id ?? '';
      app.requestUpdate();
    };
  const words = transfer ? 'transfer' : 'income';
  // Income into an account in another currency than the main one also says what it is in the main one (build.md, Income).
  const main = readers.opt(readers.str)(app.workspace?.currency);
  // A transfer with neither side in the main currency says what it is there (version 24, 16a).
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
        // A transfer from before version 24 may stay without one while its accounts stay as they are.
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
  // A member's account sits in a group of its own, and never faces another: one side is always Home's own.
  const offered = (selected: string, other?: string) => ({
    mine: open.concat(e ? own.filter(a => a.closed && a.id === selected) : []),
    theirs: byId(other ?? '')?.member
      ? []
      : all.filter(a => a.member && (!a.closed || a.id === selected)),
  });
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
  const render = (): TemplateResult => {
    // What's picked is always what's shown: a side whose pick isn't offered takes its first option.
    if (transfer)
      for (const [k, other] of sides) {
        const {mine, theirs} = offered(v[k], v[other]);
        if (v[k] === '' && forHead) continue; // asked for (6a, 7b)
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
    // An entry with a member's account Home can't use any more stays as it is (4a).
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
        ${two ? html`<p class="help">The accounts are in different currencies, so both amounts are asked.</p>` : nothing}
        ${transfer && v.head && headName ? html`<p class="help">For ${headName}</p>` : nothing}
        ${e && by ? html`<p class="help">${byLine('Added by', byWhom(e), me)}.${e.unsent ? nothing : historyLink(app, type, e.id)}</p>` : transfer ? html`<p class="help">Transfer, not spend</p>` : nothing}
        ${app.online ? nothing : html`<p class="help">${transfer ? "You're offline. Transfers need a connection: save this one when you're back." : "You're offline. Income needs a connection: save it when you're back."}</p>`}
        ${locked ? html`<p class="help">${lockedWhy}, so this transfer can't change.</p>` : nothing}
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

function deleteSheet(
  app: App,
  type: string,
  e: {id: string},
  back: () => TemplateResult
): void {
  const transfer = type === 'transfer';
  const remove = () =>
    app.run(async () => {
      await call('deleteEntry', app.current, type, e.id);
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">Delete this ${transfer ? 'transfer' : 'income'}?</h2>
    <p>${transfer ? "Both accounts' balances change back." : "Its account's balance changes back."} The Log keeps a row saying who deleted it.</p>
    ${offline(app, transfer ? 'Transfers need' : 'Income needs')}
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(back)}>Keep it</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${remove}>Delete ${transfer ? 'transfer' : 'income'}</button></div>`
  );
}
