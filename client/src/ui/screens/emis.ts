// Record an EMI (build.md, Step 3: EMIs).
// - An EMI that the user pays is one amount on one budget head, as the bank
//   shows it.
// - An EMI that the user gets on a loan given has its interest as income.
// When the user saves an EMI, the app calculates its principal and interest
// from the amount that is left on the loan. The app stores them.
// With "Change split", the user types the split of the lender.
// An EMI must have a connection, as a transfer must.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../tallybound.ts';
import type * as wire from '../../wire.ts';
import {
  byLine,
  type ByWhom,
  call,
  changedFields,
  error,
  offline,
} from '../util.ts';
import {inMain, isoDay, localDay} from '../words.ts';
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
  NOTE_MAX,
  needsMain,
  needsSecond,
} from '../../content.ts';
import {emiSplit} from '../../loan.ts';
import {loanOf, owedBefore, unrecorded} from './loans.ts';
import {may, meHex} from './entries.ts';
import {historyLink} from './history.ts';
import {newRepeat, repeatRows, saveRepeating} from './repeat.ts';
import * as readers from '../../check.ts';

const optStr = readers.opt(readers.str);

/**
 * An EMI to edit, or a transfer to change into an EMI, as the screens give it.
 * The code reads its fields where it uses them.
 */
export type EmiEntry = ByWhom & {
  id?: string;
  unsent?: boolean;
  account?: unknown;
  date?: unknown;
  due?: unknown;
  head?: unknown;
  note?: unknown;
  whose?: unknown;
  amount?: unknown;
  principal?: unknown;
  amount_head?: unknown;
  amount_main?: unknown;
  from?: unknown;
  to?: unknown;
};

/**
 * Read the value of the input or the select that an event came from.
 *
 * @param target - The target of the event.
 * @returns The value of the field.
 * @throws Malformed if the target is not a form field.
 */
const fieldValue = (target: EventTarget | null): string =>
  target instanceof HTMLSelectElement
    ? target.value
    : readers.fieldValue(target);

/**
 * Open the sheet that records an EMI on a loan, or that edits an EMI.
 *
 * If the app cannot load the data, or the loan is not one of the accounts,
 * the function does nothing.
 *
 * @param app - The app.
 * @param loanId - The ID of the loan account.
 * @param opts - The options. All of them are optional:
 *   - `e`: an EMI to edit.
 *   - `due`: the EMI to fill in.
 *   - `transfer`: an earlier transfer to change into an EMI (10a).
 *   - `confirm`: the waiting occurrence of a rule that this EMI records
 *     (5a, 7b).
 * @throws Malformed if a field has an incorrect type.
 */
export async function emiSheet(
  app: App,
  loanId: string,
  opts: {
    e?: EmiEntry;
    due?: string;
    transfer?: EmiEntry;
    confirm?: string;
  } = {}
): Promise<void> {
  const household = app.workspace?.kind === 'household';
  const [b, own, entries, members] = await Promise.all([
    call('budget', app.current, localDay()),
    call('accounts', app.current),
    call('accountEntries', app.current, loanId),
    household ? call('members', app.current) : Promise.resolve([]),
  ]).catch(
    (): [
      null,
      Result<'accounts'>,
      Result<'accountEntries'>,
      Result<'members'>,
    ] => [null, [], [], []]
  );
  const loan = own.find(a => a.id === loanId);
  if (!b || !loan) return;
  const {e, transfer} = opts;
  const paid = loan.type === 'loan_taken';
  const l = loanOf(loan);
  const me = meHex(app);
  const accounts = own.filter(
    a =>
      (!a.closed || a.id === e?.account) &&
      a.side !== 'owed' &&
      !LOAN_TYPES.includes(a.type) &&
      a.currency === loan.currency
  );
  const heads = b.heads.filter(h => h.kind !== HOME_KIND || h.id === e?.head);
  /**
   * Find an account that the EMI can use.
   *
   * @param id - The ID of the account.
   * @returns The account, or undefined if the EMI cannot use it.
   */
  const byId = (id: string) => accounts.find(a => a.id === id);
  const emis = entries
    .filter(x => x.type === 'emi')
    .toSorted((x, y) =>
      readers.str(y.date, 'date').localeCompare(readers.str(x.date, 'date'))
    );
  const skip = readers.listOf(
    [e?.id, transfer?.id].filter(Boolean),
    readers.str
  );
  const dues = unrecorded(loan, entries, e?.id);
  const transferDate = optStr(transfer?.date, 'date');
  const firstDue = transfer
    ? (dues
        .filter(d => transferDate !== undefined && d <= transferDate)
        .at(0) ?? dues[0])
    : (opts.due ?? dues[0]);
  const today = localDay();
  const last = emis[0];
  const wsCurrency = app.workspace?.currency;
  const v = e
    ? {
        account: readers.str(e.account, 'account'),
        date: readers.str(e.date, 'date'),
        due: optStr(e.due, 'due') ?? '',
        head: optStr(e.head, 'head') ?? '',
        note: optStr(e.note, 'note') ?? '',
        whose: optStr(e.whose, 'whose') ?? me,
        amount: typedAmount(readers.num(e.amount, 'amount'), loan),
        typed: true,
        principal: typedAmount(readers.num(e.principal, 'principal'), loan),
        interest: typedAmount(
          readers.num(e.amount, 'amount') -
            readers.num(e.principal, 'principal'),
          loan
        ),
        amountHead: e.amount_head
          ? typedAmount(
              readers.num(e.amount_head, 'amount_head'),
              heads.find(h => h.id === e.head) ?? loan
            )
          : '',
        amountMain:
          e.amount_main && wsCurrency
            ? typedAmount(readers.num(e.amount_main, 'amount_main'), {
                currency: wsCurrency,
                minor: minorUnits(wsCurrency),
              })
            : '',
      }
    : {
        account: transfer
          ? (optStr(paid ? transfer.from : transfer.to, 'account') ?? '')
          : (optStr(last?.account, 'account') ??
            accounts.find(a => !a.closed)?.id ??
            ''),
        date: transferDate ?? (firstDue && firstDue < today ? firstDue : today),
        due: firstDue ?? '',
        head: optStr(last?.head, 'head') ?? heads[0]?.id ?? '',
        note: optStr(transfer?.note, 'note') ?? '',
        whose: optStr(last?.whose, 'whose') ?? me,
        amount: transfer
          ? typedAmount(readers.num(transfer.amount, 'amount'), loan)
          : '',
        typed: !l,
        principal: '',
        interest: '',
        amountHead: '',
        amountMain: '',
      };
  /**
   * Calculate the split (3a), for the EMI that this payment pays.
   *
   * The calculation uses the amount that is left before the day of the
   * payment.
   *
   * @returns The split, or null if the loan has no schedule or there is no
   *   EMI to pay. Also null if the due date matches no row of the plan.
   */
  const auto = () =>
    l && v.due
      ? emiSplit(l, v.due, owedBefore(loan, entries, v.date, skip))
      : null;
  if (!e && !transfer && !v.typed)
    v.amount = auto() ? typedAmount(auto()!.amount, loan) : '';
  /** The fields of the EMI form that the user types or selects. */
  type Typed =
    | 'account'
    | 'date'
    | 'due'
    | 'head'
    | 'note'
    | 'whose'
    | 'amount'
    | 'principal'
    | 'interest'
    | 'amountHead'
    | 'amountMain';
  /**
   * Make an event handler that keeps the value of a field.
   *
   * For a new EMI with a calculated split, a change of the EMI to pay also
   * calculates the amount again.
   *
   * @param k - The field.
   * @returns The event handler.
   */
  const set = (k: Typed) => (ev: Event) => {
    v[k] = fieldValue(ev.target);
    if (k === 'due' && !e && !transfer && !v.typed && auto())
      v.amount = typedAmount(auto()!.amount, loan);
    app.requestUpdate();
  };
  /**
   * Parse a typed amount in the minor units of the loan.
   *
   * @param x - The typed text.
   * @returns The amount, or null if the text is not an amount.
   */
  const units = (x: string) => parseAmount(x, loan.minor);
  const rep = newRepeat();
  /**
   * Get the split to save: the typed split, or the amount with its calculated
   * interest.
   *
   * If the amount is less than the interest, all of the amount is interest.
   *
   * @returns The amount and the principal, or null if the split is not
   *   correct or the app cannot calculate it.
   */
  const split = (): {amount: number; principal: number} | null => {
    if (v.typed) {
      const [p, i] = [
        units(v.principal),
        v.interest === '' ? 0 : units(v.interest),
      ];
      return p === null || i === null || p < 0 || i < 0 || p + i <= 0
        ? null
        : {amount: p + i, principal: p};
    }
    const n = units(v.amount);
    const s = auto();
    if (!n || n <= 0 || !s) return null;
    return {amount: n, principal: Math.max(0, n - s.interest)};
  };
  const main = readers.opt(readers.str)(app.workspace?.currency);
  const lentTo = optStr(loan.lent_to, 'lent_to');
  const who = lentTo ?? 'they';
  /**
   * Save the EMI from the form.
   *
   * @param ev - The submit event.
   */
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const a = byId(v.account);
      if (!a) throw new Error('Pick an account');
      const s = split();
      if (!s)
        throw new Error(
          v.typed
            ? "Type the principal and interest, as the lender's statement says"
            : `Type the amount as a number, like ${typedAmount(1245500, loan)}`
        );
      if (v.date < a.opened || v.date < loan.opened)
        throw new Error(
          `Pick a day from ${isoDay(a.opened > loan.opened ? a.opened : loan.opened)}`
        );
      const note = v.note.trim();
      if (Array.from(note).length > NOTE_MAX)
        throw new Error(`Keep the note to ${NOTE_MAX} characters`);
      const fields: wire.Fields = {
        account: v.account,
        amount: s.amount,
        principal: s.principal,
        date: v.date,
      };
      if (!e)
        Object.assign(fields, {loan: loan.id, ...(l ? {due: v.due} : {})});
      if (!e && l && !v.due) throw new Error('Every EMI so far is recorded');
      if (paid) {
        const h = heads.find(x => x.id === v.head);
        if (!h) throw new Error('Pick a budget head');
        fields.head = v.head;
        if (needsSecond(h.currency, loan.currency)) {
          const n = parseAmount(v.amountHead, h.minor);
          if (!n || n <= 0) throw new Error('Type both amounts');
          fields.amount_head = n;
        } else if (e?.amount_head) fields.amount_head = 0;
      } else {
        const whose = v.whose ?? me;
        if (whose !== null) fields.whose = whose;
        if (needsMain(loan.currency, main) && s.amount > s.principal) {
          const n = parseAmount(v.amountMain, minorUnits(main));
          if (!n || n <= 0)
            throw new Error(`Add the interest in ${currencyName(main, true)}`);
          fields.amount_main = n;
        } else if (e?.amount_main) fields.amount_main = 0;
      }
      if (note || e?.note) fields.note = note;
      if (e) {
        const changed = changedFields(fields, e);
        if (Object.keys(changed).length)
          await call(
            'editEntry',
            app.current,
            'emi',
            readers.str(e.id, 'id'),
            changed
          );
        app.closeSheet();
      } else if (transfer) {
        const r = await call(
          'emiFromTransfer',
          app.current,
          readers.str(transfer.id, 'id'),
          fields
        );
        if (r.deleted) app.closeSheet();
        else stillThere(app, transfer);
      } else if (opts.confirm) {
        await call('confirmDue', app.current, opts.confirm, fields);
        app.closeSheet();
      } else if (rep.on && l) {
        await saveRepeating(app, 'emi', fields, rep);
        app.closeSheet();
      } else {
        await call('addEntry', app.current, 'emi', fields);
        app.closeSheet();
      }
    });
  };
  /**
   * Show the EMI sheet.
   *
   * @returns The sheet.
   * @throws Malformed if a field has an incorrect type.
   */
  const render = (): TemplateResult => {
    const a = byId(v.account);
    const h = heads.find(x => x.id === v.head);
    const s = split();
    const i = s ? s.amount - s.principal : null;
    const auto0 = auto();
    /**
     * Format an amount in the currency of the loan.
     *
     * @param n - The amount, in minor units.
     * @returns The formatted amount.
     */
    const money = (n: number) => formatAmount(n, loan.currency, loan.minor);
    const by = e?.by
      ? html`${byLine('Added by', e, me)}.${e.unsent ? nothing : historyLink(app, 'emi', readers.str(e.id, 'id'))}`
      : '';
    const title = transfer
      ? 'Turn this into an EMI'
      : e
        ? 'Edit EMI'
        : paid
          ? `EMI for ${loan.name}`
          : `EMI from ${lentTo ?? loan.name}`;
    const eDue = optStr(e?.due, 'due');
    const offered = e ? (eDue ? [eDue] : []) : dues;
    const line =
      s && i !== null
        ? paid
          ? `${money(s.principal)} lowers what you owe. ${money(i)} is interest.`
          : `${money(s.principal)} lowers what ${who} owes. ${money(i)} is interest, as income.`
        : '';
    return html`<h2 class="title small">${title}</h2>
      <form @submit=${save} novalidate>
        ${
          v.typed
            ? html`<p class="big-amt">${paid ? '' : '+'}${s ? money(s.amount) : formatAmount(0, loan.currency, loan.minor)}</p>`
            : html`<label class="amount-field"><span class="cur">${paid ? '' : '+'}${currencySymbol(loan.currency)}</span>
          <input class="amt-big" inputmode="decimal" aria-label="Amount" .value=${v.amount} @input=${set('amount')} placeholder="0.00" ?autofocus=${!e}></label>`
        }
        <div class="group">
          <label class="field"><span>${paid ? 'From' : 'Into'}</span><select @change=${set('account')}>${v.account === '' ? html`<option value="" selected disabled>Pick an account</option>` : nothing}
            ${accounts.map(x => html`<option value=${x.id} ?selected=${x.id === v.account}>${x.name}</option>`)}</select></label>
          <label class="field"><span>When</span><input type="date" .value=${v.date} min=${loan.opened} @input=${set('date')} required></label>
          ${l ? html`<label class="field"><span>Which EMI</span><select @change=${set('due')} ?disabled=${!!e}>${offered.map(d => html`<option value=${d} ?selected=${d === v.due}>Due ${isoDay(d)}</option>`)}</select></label>` : nothing}
          ${
            paid
              ? html`<label class="field"><span>Budget head</span><select @change=${set('head')}>${heads.map(x => html`<option value=${x.id} ?selected=${x.id === v.head}>${x.name}</option>`)}</select></label>
            ${h && needsSecond(h.currency, loan.currency) ? html`<label class="field"><span>From ${h.name}</span><input class="amt-in" inputmode="decimal" .value=${v.amountHead} @input=${set('amountHead')} placeholder=${formatAmount(0, h.currency, h.minor)}></label>` : nothing}`
              : html`${
                  members.length > 1
                    ? html`<label class="field"><span>Whose</span><select @change=${set('whose')}>${members.map(
                        m =>
                          html`<option value=${m.userId} ?selected=${m.userId === v.whose}>${m.me ? 'Yours' : (m.name ?? 'A member')}</option>`
                      )}</select></label>`
                    : nothing
                }
              ${needsMain(loan.currency, main) ? html`<label class="field"><span>Interest, ${inMain(main).toLowerCase()}</span><input class="amt-in" inputmode="decimal" .value=${v.amountMain} @input=${set('amountMain')} placeholder=${formatAmount(0, main, minorUnits(main))}></label>` : nothing}`
          }
          <label class="field"><span>Note</span><input .value=${v.note} @input=${set('note')}></label>
          ${!e && !transfer && !opts.confirm && l && may(app, 'rule') ? repeatRows(app, rep, v.due || v.date, {emi: true}) : nothing}
        </div>
        ${
          v.typed
            ? html`<div class="group">
            <label class="field"><span>Principal</span><input class="amt-in" inputmode="decimal" aria-label="Principal" .value=${v.principal} @input=${set('principal')} placeholder=${l ? '' : "From the lender's statement"}></label>
            <label class="field"><span>${paid ? 'Interest' : 'Interest, as income'}</span><input class="amt-in" inputmode="decimal" aria-label="Interest" .value=${v.interest} @input=${set('interest')} placeholder=${formatAmount(0, loan.currency, loan.minor)}></label></div>
          <p class="small-note">${
            l
              ? html`As the lender's statement says. <button type="button" class="link" @click=${() => {
                  v.typed = false;
                  v.amount = s ? typedAmount(s.amount, loan) : v.amount;
                  app.requestUpdate();
                }}>Work it out again</button>`
              : "This loan has no schedule, so type the lender's split."
          }</p>`
            : html`<p class="small-note">${line ? `${line} Calculated from the remaining amount. ` : auto0 ? '' : 'Pick the EMI it pays. '}<button type="button" class="link" @click=${() => {
                v.typed = true;
                if (s)
                  [v.principal, v.interest] = [
                    typedAmount(s.principal, loan),
                    typedAmount(s.amount - s.principal, loan),
                  ];
                app.requestUpdate();
              }}>Change split</button></p>`
        }
        ${by ? html`<p class="small-note">${by}</p>` : nothing}
        ${offline(app, 'save an EMI')}
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online || (v.typed && !l && units(v.principal) === null)}>${e ? 'Save changes' : transfer ? 'Save EMI and delete the transfer' : 'Save EMI'}</button></div>
        ${
          e && may(app, 'emi', 'delete')
            ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() =>
                app.openSheet(
                  () => html`<h2 class="title small">Delete this EMI?</h2>
          <p>${paid ? 'Its account, the loan and its budget head change back.' : 'Its account and the loan change back.'} The Log keeps a row that shows who deleted it.</p>
          ${offline(app, 'delete an EMI')}${error(app.error)}
          <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(render)}>Keep it</button>
            <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() =>
              app.run(async () => {
                await call(
                  'deleteEntry',
                  app.current,
                  'emi',
                  readers.str(e.id, 'id')
                );
                app.closeSheet();
              })}>Delete EMI</button></div>`
                )}>Delete EMI</button></p>`
            : nothing
        }
        ${a === undefined && accounts.length === 0 ? html`<p class="help">Add an account in ${currencyName(loan.currency, true)} to pay it from.</p>` : nothing}
      </form>`;
  };
  app.openSheet(render);
}

/**
 * Open a sheet that tells that the EMI is saved but the transfer is not
 * deleted (10a).
 *
 * The sheet lets the user delete the transfer again.
 *
 * @param app - The app.
 * @param transfer - The transfer.
 */
function stillThere(app: App, transfer: EmiEntry): void {
  app.error = '';
  app.openSheet(
    () => html`<h2 class="title small">The transfer is not deleted</h2>
    <p>Tallybound saved the EMI, but it could not delete the transfer. Until you delete it, the money counts twice.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Later</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          await call(
            'deleteEntry',
            app.current,
            'transfer',
            readers.str(transfer.id, 'id')
          );
          app.closeSheet();
        })}>Delete the transfer</button></div>`
  );
}
