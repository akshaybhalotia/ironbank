// Debts between members (build.md, Step 4, part 2): Paid for someone, Between members on Home's Books, and Settle up.
// A debt is paid_for owing paid_by; a settling is paid_by paying paid_to back, by transfer or outside ironbank.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../ironbank.ts';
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
/** Two members' debts and settlings in one currency. */
type Pair = Debts['pairs'][number];
/** A debt, with what's left of it. */
type DebtRec = Pair['debts'][number];
/** A settling. */
type SettleRec = Pair['settles'][number];
/** A row under a pair: a debt or a settling. */
type Row = (DebtRec & {type: 'debt'}) | (SettleRec & {type: 'settle'});
/** Who's who, for names: the members' names and your own id. */
type People = {
  me: string;
  names: Readonly<Record<string, {name: string | null}>>;
};
/** An account that a settling's transfer can use: Home's own, or one a member lets it use. */
type Choice = {
  id: string;
  name: string;
  opened: string;
  member?: boolean;
  owner?: string;
};
const optStr = readers.opt(readers.str);

/**
 * Read a record's field that its type leaves out: a debt keeps all its fields (note, recorded_by), though the
 * engine's type for a pair's debts names only some.
 *
 * @param x - The record.
 * @param k - The field.
 * @returns The field's value, if any.
 */
const field = (x: Readonly<Record<string, unknown>>, k: string): unknown =>
  x[k];

// "You", or a member's own name, kept once they've left (7a).
export const personName = (d: People, id: string | null): string =>
  id === d.me ? 'You' : (d.names[id ?? '']?.name ?? 'A member');
const lower = (s: string) => (s === 'You' ? 'you' : s);
const money = (n: number, currency: string) =>
  formatAmount(n, currency, minorUnits(currency));
// "You owe Partner", "Partner owes you".
const owesLine = (d: People, owes: string | null, to: string | null) =>
  `${personName(d, owes)} ${owes === d.me ? 'owe' : 'owes'} ${lower(personName(d, to))}`;
// Whoever recorded it, either person it names, or an earner may change or delete it (5a).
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

// Between members, on a household's Books (9a): per pair and currency, each debt and settling under it, oldest first.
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
          ? html`<button class="pill" @click=${() => void settleSheet(app, d, p)}>Settle up</button>`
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

function debtRow(app: App, d: Debts, x: Row): TemplateResult {
  const debt = x.type === 'debt';
  const what =
    x.type === 'debt'
      ? optStr(field(x, 'note'), 'note') || 'Paid for someone'
      : `${personName(d, x.paid_by)} settled with ${lower(personName(d, x.paid_to))}`;
  const meta =
    x.type === 'debt'
      ? `Paid by ${lower(personName(d, x.paid_by))} for ${lower(personName(d, x.paid_for))}, ${isoDay(x.date)}${x.settled ? '' : x.left < x.amount ? `. ${money(x.left, x.currency)} still owed` : ''}`
      : `${x.transfer ? 'By transfer' : 'Outside ironbank'}, ${isoDay(x.date)}`;
  return html`<button class="item log-row" @click=${() => void (x.type === 'debt' ? debtSheet(app, x) : settledSheet(app, d, x))}>
    <span class="face ${x.paid_by === d.me ? 'me' : ''}">${personName(d, x.paid_by).charAt(0)}</span>
    <span><span class="what">${what}${x.type === 'debt' && x.settled ? html`<span class="stamp settled">Settled</span>` : nothing}</span><span class="meta">${meta}</span></span>
    <span class="amt ${debt ? '' : 'in'}">${money(x.amount, x.currency)}</span></button>`;
}

// Paid for someone (7a, 8a): who paid, who for (the payer too, if they like: their own part is left out), evenly or by
// amounts. With e, one debt opened to change its amount, date or note, or delete it (5a).
export async function debtSheet(app: App, e?: DebtRec): Promise<void> {
  const d = await call('debts', app.current).catch(() => null);
  if (!d) return;
  if (e) {
    editDebt(app, d, e);
    return;
  }
  const members = d.members; // current members only: a debt can't name someone who's left (7a)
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
  const minor = () => minorUnits(v.currency);
  const chosen = () => members.filter(m => v.for.has(m));
  const total = () => parseAmount(v.amount, minor()) ?? 0;
  // Each chosen person's part, in the order shown; the extra smallest units to the first named (6a).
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
  const set = (k: 'amount' | 'date' | 'note') => (ev: Event) => {
    v[k] = readers.elementOf(ev.target, HTMLInputElement).value;
    app.requestUpdate();
  };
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
        throw new Error(`Make the parts add up to ${money(t, v.currency)}`);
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
        <div class="seg" role="radiogroup" aria-label="How it's split">${[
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
            v.parts[m] = readers.elementOf(ev.target, HTMLInputElement).value;
            app.requestUpdate();
          }}
            placeholder=${formatAmount(0, v.currency, minor())}></label>`
              )}</div>`
            : nothing
        }
        ${owed.length ? html`<div class="split">${owed.map(p => html`<div>${owesLine(d, p.member, v.paidBy)}<span class="amt">${money(p.amount, v.currency)}</span></div>`)}</div>` : nothing}
        ${v.for.has(v.paidBy) ? html`<p class="help">${personName(d, v.paidBy)}'s own part isn't owed to anyone.</p>` : nothing}
        <div class="group">
          <label class="field"><span>When</span><input type="date" .value=${v.date} @input=${set('date')} required></label>
          <label class="field"><span>Note</span><input .value=${v.note} @input=${set('note')} placeholder="Concert tickets"></label>
        </div>
        <p class="help">Only in ${wsName(app.workspace)}: nobody's books change. Whoever it names is told.</p>
        ${error(app.error)}
        <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online}>Save</button></div>
        ${app.online ? nothing : html`<p class="small-note">You're offline. Debts need a connection: save this one when you're back.</p>`}
      </form>`;
  };
  app.openSheet(render);
}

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
  const set = (k: keyof typeof v) => (ev: Event) => {
    v[k] = readers.elementOf(ev.target, HTMLInputElement).value;
    app.requestUpdate();
  };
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
  const render =
    (): TemplateResult => html`<h2 class="title small">${owesLine(d, e.paid_for, e.paid_by)}</h2>
    <form @submit=${save} novalidate>
      <label class="amount-field"><span class="cur">${currencySymbol(e.currency)}</span>
        <input class="amt-big" inputmode="decimal" aria-label="Amount" .value=${v.amount} @input=${set('amount')} ?disabled=${!can}></label>
      <div class="group">
        <label class="field"><span>When</span><input type="date" .value=${v.date} @input=${set('date')} ?disabled=${!can}></label>
        <label class="field"><span>Note</span><input .value=${v.note} @input=${set('note')} ?disabled=${!can}></label>
      </div>
      <p class="small-note">Paid by ${lower(personName(d, e.paid_by))} for ${lower(personName(d, e.paid_for))}. ${e.settled ? 'Settled.' : e.left < e.amount ? `${money(e.left, e.currency)} still owed.` : ''}${historyLink(app, 'debt', e.id)}</p>
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>${can ? 'Cancel' : 'Close'}</button>
        ${can ? html`<button class="pill" ?disabled=${app.busy || !app.online}>Save changes</button>` : nothing}</div>
      ${
        mayChange(app, d, 'debt', e, 'delete')
          ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() =>
              app.openSheet(
                () => html`<h2 class="title small">Delete this debt?</h2>
        <p>What's owed between ${lower(personName(d, e.paid_by))} and ${lower(personName(d, e.paid_for))} changes back. The Log keeps a row saying who deleted it, and it can be restored from there.</p>${error(app.error)}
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

// Settle up (8a, 9b): a transfer between accounts in Home's books, in the debt's currency, or outside ironbank; less than
// all of it is a part-payment. One side of a transfer is always one of Home's own accounts.
export async function settleSheet(app: App, d: Debts, p: Pair): Promise<void> {
  const [own, theirs] = await Promise.all([
    call('accounts', app.current),
    call('memberAccounts', app.current),
  ]).catch((): [Result<'accounts'>, Result<'memberAccounts'>] => [[], []]);
  const fits = (a: {closed: boolean; currency: string; type?: string}) =>
    !a.closed &&
    a.currency === p.currency &&
    !(a.type !== undefined && LOAN_TYPES.includes(a.type));
  const accounts: Choice[] = [
    ...own.filter(fits).map(a => ({id: a.id, name: a.name, opened: a.opened})),
    ...theirs.filter(fits).map(a => ({...a, name: a.label, member: true})),
  ];
  const byId = new Map(accounts.map(a => [a.id, a]));
  const ownedBy = (u: string | null) =>
    accounts.find(a => a.member && a.owner === u)?.id;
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
  const set =
    (k: 'amount' | 'from' | 'to' | 'date' | 'note') => (ev: Event) => {
      v[k] = readers.elementOf(ev.target, HTMLInputElement).value;
      if (k === 'from' && !toList(v.from).some(a => a.id === v.to))
        v.to = toList(v.from)[0]?.id ?? '';
      app.requestUpdate();
    };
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
  const render = (): TemplateResult => {
    const units = parseAmount(v.amount, p.minor) ?? 0;
    return html`<h2 class="title small">Settle up with ${lower(personName(d, p.owes === d.me ? p.to : p.owes))}</h2>
    <form @submit=${save} novalidate>
      <label class="amount-field"><span class="cur">${currencySymbol(p.currency)}</span>
        <input class="amt-big" inputmode="decimal" aria-label="Amount" .value=${v.amount} @input=${set('amount')}></label>
      <p class="help">${owesLine(d, p.owes, p.to)} ${money(p.amount, p.currency)}.${units > 0 && units < p.amount ? ` A part-payment: ${money(p.amount - units, p.currency)} stays owed.` : ''}</p>
      ${
        transfer
          ? html`<div class="seg" role="radiogroup" aria-label="How">${[
              ['transfer', 'A transfer'],
              ['outside', 'Outside ironbank'],
            ].map(
              ([k, l]) => html`<label><input type="radio" name="settle-how"
        .checked=${v.how === k} @change=${() => {
          v.how = k;
          app.requestUpdate();
        }}><span>${l}</span></label>`
            )}</div>`
          : html`<p class="help">No two accounts in ${wsName(app.workspace)}'s books fit, so it's settled outside ironbank.</p>`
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
      ${v.how === 'transfer' ? html`<p class="help">Any account in ${wsName(app.workspace)}'s books: its own, or ones members let it use. It's recorded as a transfer too.</p>` : nothing}
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
        <button class="pill" ?disabled=${app.busy || !app.online}>Settle</button></div>
      ${app.online ? nothing : html`<p class="small-note">You're offline. Settling up needs a connection.</p>`}
    </form>`;
  };
  app.openSheet(render);
}

/**
 * An account as an option in a list.
 *
 * @param sel - The id of the account that's chosen.
 * @returns The option for an account.
 */
const option = (sel: string) => (a: Choice) =>
  html`<option value=${a.id} ?selected=${a.id === sel}>${a.name}</option>`;

// A settling, opened from Between members: what it was, its history, and deleting it (5a). Its transfer stays.
function settledSheet(app: App, d: Debts, s: SettleRec): void {
  const note = optStr(s.note, 'note');
  const render =
    (): TemplateResult => html`<h2 class="title small">${personName(d, s.paid_by)} settled ${money(s.amount, s.currency)} with ${lower(personName(d, s.paid_to))}</h2>
    <p>${s.transfer ? 'By transfer' : 'Outside ironbank'}, on ${isoDay(s.date)}${note ? `. ${note}` : ''}.${historyLink(app, 'settle', s.id)}</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button></div>
    ${
      mayChange(app, d, 'settle', s, 'delete')
        ? html`<p class="foot-links"><button type="button" class="link danger" @click=${() =>
            app.openSheet(
              () => html`<h2 class="title small">Delete this settling?</h2>
      <p>What it paid back is owed again.${s.transfer ? " Its transfer stays in the Log: delete that too if the money didn't move." : ''}</p>${error(app.error)}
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

/** A Log row for a debt or settling, as far as its words go. */
export type DebtLogRow = {
  type?: string;
  action?: string;
  fields?: Readonly<Record<string, unknown>> | null;
  parts?: ReadonlyArray<Readonly<Record<string, unknown>>>;
};

/**
 * A name with its first letter in capitals.
 *
 * @param s - The name.
 * @returns The name, capitalised.
 */
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// The Log's words for a debt or settling (debts that were recorded together are one row, 1a).
export function debtWords(
  r: DebtLogRow,
  who: (id: string) => string,
  by: string
): {title: string; meta: string} {
  const f = r.fields ?? {};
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
    meta: `${f.transfer ? 'By transfer' : 'Outside ironbank'}. Settling, ${verb} by ${by}`,
  };
}
