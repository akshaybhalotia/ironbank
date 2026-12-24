// Recording an EMI (build.md, Step 3: EMIs): one amount on one budget head, as the bank shows it, or received on a loan
// given with its interest as income. Its principal and interest are worked out from what's left when it's saved, and
// stored; Change split takes the lender's. Needs a connection, like a transfer.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {
  byLine,
  call,
  changedFields,
  error,
  type Json,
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

// opts.e: an EMI to edit; opts.due: the EMI to fill in; opts.transfer: an earlier transfer to turn into an EMI (10a);
// opts.confirm: the waiting occurrence of a rule this records (5a, 7b).
export async function emiSheet(
  app: App,
  loanId: string,
  opts: {e?: Json; due?: string; transfer?: Json; confirm?: string} = {}
): Promise<void> {
  const household = app.workspace?.kind === 'household';
  const [b, own, entries, members] = await Promise.all([
    call('budget', app.current, localDay()),
    call('accounts', app.current) as Promise<Json[]>,
    call('accountEntries', app.current, loanId) as Promise<Json[]>,
    household
      ? (call('members', app.current) as Promise<Json[]>)
      : Promise.resolve([]),
  ]).catch(() => [null, [], [], []] as [null, Json[], Json[], Json[]]);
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
  const heads = ((b.heads ?? []) as Json[]).filter(
    h => h.kind !== HOME_KIND || h.id === e?.head
  );
  const byId = (id: string) => accounts.find(a => a.id === id);
  const emis = entries
    .filter(x => x.type === 'emi')
    .sort((x, y) => y.date.localeCompare(x.date));
  const skip = readers.listOf(
    [e?.id, transfer?.id].filter(Boolean),
    readers.str
  );
  const dues = unrecorded(loan, entries, e?.id);
  const firstDue = transfer
    ? (dues.filter(d => d <= transfer.date).at(0) ?? dues[0])
    : (opts.due ?? dues[0]);
  const today = localDay();
  const last = emis[0];
  const v: Json = e
    ? {
        account: e.account,
        date: e.date,
        due: e.due,
        head: e.head,
        note: e.note ?? '',
        whose: e.whose ?? me,
        amount: typedAmount(e.amount, loan),
        typed: true,
        principal: typedAmount(e.principal, loan),
        interest: typedAmount(e.amount - e.principal, loan),
        amountHead: e.amount_head
          ? typedAmount(e.amount_head, heads.find(h => h.id === e.head) ?? loan)
          : '',
        amountMain:
          e.amount_main && app.workspace?.currency
            ? typedAmount(e.amount_main, {
                currency: app.workspace.currency,
                minor: minorUnits(app.workspace.currency),
              })
            : '',
      }
    : {
        account: transfer
          ? paid
            ? transfer.from
            : transfer.to
          : (last?.account ?? accounts.find(a => !a.closed)?.id ?? ''),
        date:
          transfer?.date ?? (firstDue && firstDue < today ? firstDue : today),
        due: firstDue ?? '',
        head: last?.head ?? heads[0]?.id ?? '',
        note: transfer?.note ?? '',
        whose: last?.whose ?? me,
        amount: transfer ? typedAmount(transfer.amount, loan) : '',
        typed: !l,
        principal: '',
        interest: '',
        amountHead: '',
        amountMain: '',
      };
  // The split worked out (3a): on what's left before the day it's paid, for the EMI it pays.
  const auto = () =>
    l && v.due
      ? emiSplit(l, v.due, owedBefore(loan, entries, v.date, skip))
      : null;
  if (!e && !transfer && !v.typed)
    v.amount = auto() ? typedAmount(auto()!.amount, loan) : '';
  const set = (k: string) => (ev: Event) => {
    v[k] = readers.elementOf(ev.target, HTMLInputElement).value;
    if (k === 'due' && !e && !transfer && !v.typed && auto())
      v.amount = typedAmount(auto()!.amount, loan);
    app.requestUpdate();
  };
  const units = (x: unknown) => parseAmount(String(x), loan.minor);
  const rep = newRepeat();
  // What's saved: the typed split, or the amount with its interest worked out (all of it interest when that's less).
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
  const who = loan.lent_to ?? 'they';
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
      const note = String(v.note).trim();
      if ([...note].length > NOTE_MAX)
        throw new Error(`Keep the note to ${NOTE_MAX} characters`);
      const fields: Json = {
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
          const n = parseAmount(String(v.amountHead), h.minor);
          if (!n || n <= 0) throw new Error('Type both amounts');
          fields.amount_head = n;
        } else if (e?.amount_head) fields.amount_head = 0;
      } else {
        fields.whose = v.whose ?? me;
        if (needsMain(loan.currency, main) && s.amount > s.principal) {
          const n = parseAmount(String(v.amountMain), minorUnits(main));
          if (!n || n <= 0)
            throw new Error(`Add the interest in ${currencyName(main, true)}`);
          fields.amount_main = n;
        } else if (e?.amount_main) fields.amount_main = 0;
      }
      if (note || e?.note) fields.note = note;
      if (e) {
        const changed = changedFields(fields, e);
        if (Object.keys(changed).length)
          await call('editEntry', app.current, 'emi', e.id, changed);
        app.closeSheet();
      } else if (transfer) {
        const r = await call(
          'emiFromTransfer',
          app.current,
          transfer.id,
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
  const render = (): TemplateResult => {
    const a = byId(v.account);
    const h = heads.find(x => x.id === v.head);
    const s = split();
    const i = s ? s.amount - s.principal : null;
    const auto0 = auto();
    const money = (n: number) => formatAmount(n, loan.currency, loan.minor);
    const by = e?.by
      ? html`${byLine('Added by', e, me)}.${e.unsent ? nothing : historyLink(app, 'emi', e.id)}`
      : '';
    const title = transfer
      ? 'Turn this into an EMI'
      : e
        ? 'Edit EMI'
        : paid
          ? `EMI for ${loan.name}`
          : `EMI from ${loan.lent_to ?? loan.name}`;
    const offered = e ? [e.due].filter(Boolean) : dues;
    const line =
      s && i !== null
        ? paid
          ? `${money(s.principal)} lowers what you owe; ${money(i)} is interest.`
          : `${money(s.principal)} lowers what ${who} owes; ${money(i)} is interest, as income.`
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
            : html`<p class="small-note">${line ? `${line} Worked out from what's left. ` : auto0 ? '' : 'Pick the EMI it pays. '}<button type="button" class="link" @click=${() => {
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
        ${offline(app, 'EMIs need')}
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online || (v.typed && !l && units(v.principal) === null)}>${e ? 'Save changes' : transfer ? 'Save EMI and delete the transfer' : 'Save EMI'}</button></div>
        ${
          e && may(app, 'emi', 'delete')
            ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() =>
                app.openSheet(
                  () => html`<h2 class="title small">Delete this EMI?</h2>
          <p>${paid ? 'Its account, the loan and its budget head change back.' : 'Its account and the loan change back.'} The Log keeps a row saying who deleted it.</p>
          ${offline(app, 'EMIs need')}${error(app.error)}
          <div class="actions"><button class="pill quiet" @click=${() => app.openSheet(render)}>Keep it</button>
            <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() =>
              app.run(async () => {
                await call('deleteEntry', app.current, 'emi', e.id);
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

// The EMI is saved but the transfer wasn't deleted (10a): say so, and offer to delete it again.
function stillThere(app: App, transfer: Json): void {
  app.error = '';
  app.openSheet(
    () => html`<h2 class="title small">The transfer is still there</h2>
    <p>The EMI is saved, but the transfer couldn't be deleted, so the money counts twice until it is.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Later</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          await call('deleteEntry', app.current, 'transfer', transfer.id);
          app.closeSheet();
        })}>Delete the transfer</button></div>`
  );
}
