// A record's history (build.md, Step 4, part 1): each change, oldest first, with who made it and when. A deleted
// entry, budget head or group ends in Restore, for whoever may add one; accounts' histories are only to read.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../ironbank.ts';
import {call, error, loadOnce, screenState, sentence} from '../util.ts';
import {changeWhy, day, initial, isoDay} from '../words.ts';
import {may, meHex} from './entries.ts';
import {RESTORABLE} from '../../content.ts';
import * as readers from '../../check.ts';

/** A record's history, as the engine gives it. */
type History = Result<'history'>;
/** One change in a record's history. */
type Change = History['changes'][number];
/** One field a change set: its name, and what it was (on an edit) and became. */
type FieldChange = Change['fields'][number];

/** The history screen's own state. */
type State = {h?: History; busy?: boolean; loaded?: number};
const state = screenState<State>(() => ({}));

// Each kind's name in a sentence, and where its Back goes.
const KIND: Record<string, [word: string, back: string, label: string]> = {
  spend: ['spend', '/', 'Log'],
  refund: ['refund', '/', 'Log'],
  transfer: ['transfer', '/', 'Log'],
  income: ['income entry', '/', 'Log'],
  emi: ['EMI', '/', 'Log'],
  head: ['budget head', '/budget', 'Budget'],
  group: ['group', '/budget', 'Budget'],
  account: ['account', '/books', 'Books'],
  debt: ['debt', '/books', 'Books'],
  settle: ['settling', '/books', 'Books'],
  rule: ['repeating rule', '/repeating', 'Repeating'],
};

const LABEL: Record<string, string> = {
  account: 'Account',
  from: 'From',
  to: 'To',
  head: 'Budget head',
  amount: 'Amount',
  amount_to: 'Amount received',
  amount_head: 'Amount in the budget head',
  amount_main: 'Amount in the main currency',
  date: 'Date',
  note: 'Note',
  kind: 'Kind',
  whose: 'Whose',
  name: 'Name',
  group: 'Group',
  colour: 'Colour',
  every: 'Every',
  target: 'Target',
  by: 'By',
  refill: 'Refill',
  principal: 'Principal',
  closed: 'Closed',
  opening: 'Opening balance',
  currency: 'Currency',
  shares: 'Shares',
  choices: "Target's choices",
  terms: 'Terms',
  loan: 'Loan',
  type: 'Type',
  paid_by: 'Paid by',
  paid_for: 'Paid for',
  paid_to: 'Paid to',
};
const label = (k: string) =>
  LABEL[k] ?? k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' ');
// A head's from and by, and an entry's date, are days.
const shown = (v: string | null) =>
  v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? isoDay(v) : v;
const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });

// "₹340.00 from Credit card, for Travel": what a record is, from its fields in words.
function summary(
  type: string,
  fields: ReadonlyArray<{field: string; to: string | null}>
): string {
  const f = Object.fromEntries(fields.map(x => [x.field, shown(x.to)]));
  if (type === 'spend' || type === 'emi')
    return [
      f.amount,
      f.account && `from ${f.account}`,
      f.head && `for ${f.head}`,
    ]
      .filter(Boolean)
      .join(', ')
      .replace(', from', ' from');
  if (type === 'refund' || type === 'income')
    return [
      f.amount,
      f.account && `into ${f.account}`,
      f.head && `for ${f.head}`,
    ]
      .filter(Boolean)
      .join(', ')
      .replace(', into', ' into');
  if (type === 'transfer')
    return [f.amount, f.from && `from ${f.from}`, f.to && `to ${f.to}`]
      .filter(Boolean)
      .join(' ');
  if (type === 'head')
    return [f.name, f.amount, f.group && `in ${f.group}`]
      .filter(Boolean)
      .join(', ');
  if (type === 'debt')
    return `${f.amount}, paid by ${f.paid_by} for ${f.paid_for}${f.note ? `: ${f.note}` : ''}`;
  if (type === 'settle')
    return `${f.amount}, paid by ${f.paid_by} to ${f.paid_to}`;
  return f.name ?? '';
}

// "Amount ₹340.00 → ₹430.00", "Note added: Airport cab", "Shares changed".
function changeLine(x: FieldChange): string {
  const was =
    'from' in x ? readers.nullable(readers.str)(x.from, 'from') : undefined;
  const from = was === undefined ? undefined : shown(was);
  const to = shown(x.to);
  if (to === '' || from === '') return `${label(x.field)} changed`;
  if (from === null) return `${label(x.field)} added: ${to}`;
  return `${label(x.field)} ${from} → ${to}`;
}

// A refusal, in words that say what to do first (the board's "when it can't come back").
function restoreWhy(e: unknown, kind: string): string {
  const code = readers.opt(readers.str)(readers.isRec(e) ? e.code : undefined);
  if (code === 'account_closed')
    return `Its account is closed. Reopen it in Books, then restore this ${kind}.`;
  if (code === 'no_head')
    return `Its budget head was deleted. Restore that first, then this ${kind}.`;
  if (code === 'no_account')
    return `Its account was deleted, so this ${kind} can't come back.`;
  if (code === 'not_allowed')
    return `Your role doesn't let you add a ${kind}, so you can't restore one.`;
  if (code === 'not_deleted')
    return "It's already back: someone restored it first.";
  if (code === 'bad_field' && kind === 'budget head')
    return "Its target's month comes before next month, when it would start again, so it can't come back as it was.";
  if (code === 'offline') return 'Restoring needs a connection.';
  return code && code !== 'not_restorable'
    ? `${changeWhy(code)}.`
    : sentence(e);
}

export function history(app: App): TemplateResult {
  const [, , type, id] = app.path.split('/');
  const [kind, back, backLabel] = KIND[type] ?? ['record', '/', 'Log'];
  const v = state(app);
  loadOnce(
    v,
    app,
    () =>
      void call('history', app.current, type, id).then(
        h => {
          v.h = h;
          app.requestUpdate();
        },
        (e: unknown) => {
          app.error = sentence(e);
          app.requestUpdate();
        }
      )
  );
  const top = html`<a class="back" href=${back}><ib-icon name="back"></ib-icon>${backLabel}</a><h1 class="title">History</h1>`;
  const h = v.h;
  if (!h) return html`${top}${error(app.error)}`;
  if (!h.changes.length)
    return html`${top}<p class="lede">Nothing's known about this ${kind} here.</p>`;
  const me = meHex(app);
  const who = (c: Change) => (c.by === me ? 'you' : (c.byName ?? 'someone'));
  const row = (
    c: Change,
    what: string,
    extra = ''
  ) => html`<div class="item log-row">
    <span class="face ${c.by === me ? 'me' : ''}">${initial(c.by === me ? 'Y' : (c.byName ?? '?'))}</span>
    <span><span class="what">${what}</span><span class="meta">By ${who(c)}${c.byIsUsername && c.by !== me ? ' (their username)' : ''}, ${day(c.at)}, ${clock(c.at)}${extra}</span></span></div>`;
  const rows = h.changes.flatMap(c => {
    if (c.action === 'create')
      return [
        row(
          c,
          'Added',
          summary(type, c.fields) ? `. ${summary(type, c.fields)}` : ''
        ),
      ];
    if (c.action === 'delete') return [row(c, 'Deleted')];
    const from =
      c.action === 'restore'
        ? c.fields.find(x => x.field === 'from')?.to
        : null; // a head starts again
    if (c.action === 'restore')
      return [
        row(c, 'Restored', from ? `. Its money starts ${isoDay(from)}` : ''),
      ];
    return c.fields.length
      ? c.fields.map(x => row(c, changeLine(x)))
      : [row(c, 'Changed')];
  });
  const restorable = h.deleted && RESTORABLE.includes(type) && may(app, type);
  const restore = async () => {
    v.busy = true;
    app.error = '';
    app.requestUpdate();
    try {
      await call('restore', app.current, type, id);
      v.loaded = undefined; // read the history again, now ending in Restored
    } catch (e) {
      app.error = restoreWhy(e, kind);
    }
    v.busy = false;
    app.requestUpdate();
  };
  const brings = summary(type, h.now);
  const dated = h.now.find(x => x.field === 'date')?.to;
  return html`${top}<p class="lede">${h.deleted ? `This ${kind} is deleted.` : `Every change to this ${kind}, oldest first.`}</p>
    <div class="group">${rows}</div>
    ${
      restorable
        ? html`<p class="help">Restoring brings back ${brings || `this ${kind}`}${dated ? `, dated ${isoDay(dated)}` : ''}, as it was when deleted.${type === 'head' ? ' It starts again empty, and its money starts with next month.' : ''}</p>
      ${error(app.error)}
      <p><button class="pill" ?disabled=${v.busy || !app.online} @click=${restore}>Restore</button></p>
      ${app.online ? nothing : html`<p class="help">Restoring needs a connection.</p>`}`
        : error(app.error)
    }`;
}

// "History" under a sheet's by-line or on a page: the record's changes, on a screen of their own.
export const historyLink = (
  app: App,
  type: string,
  id: string
): TemplateResult =>
  html` <button class="link" type="button" @click=${() => {
    app.closeSheet();
    app.go(`/history/${type}/${id}`);
  }}>History</button>`;
