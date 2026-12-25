// The history of a record (build.md, Step 4, part 1). It shows each change,
// the oldest first, with the person who made it and the time.
// The history of a deleted entry, budget head or group ends with Restore.
// Restore is for the users who can add a record of that kind.
// The histories of accounts are only to read.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../ironbank.ts';
import {call, error, loadOnce, screenState, sentence} from '../util.ts';
import {changeWhy, day, initial, isoDay} from '../words.ts';
import {may, meHex} from './entries.ts';
import {RESTORABLE} from '../../content.ts';
import * as readers from '../../check.ts';

/** The history of a record, as the engine gives it. */
type History = Result<'history'>;
/** One change in the history of a record. */
type Change = History['changes'][number];
/**
 * One field that a change set: its name, its old value (on an edit), and its
 * new value.
 */
type FieldChange = Change['fields'][number];

/** The state of the history screen. */
type State = {h?: History; busy?: boolean; loaded?: number};
const state = screenState<State>(() => ({}));

// For each kind: its name in a sentence, and where its Back link goes.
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
  colour: 'Color',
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
/**
 * Get the label of a field.
 *
 * @param k - The name of the field.
 * @returns The label. If the field has no label, the name with a capital
 *   letter first and spaces in place of underscores.
 */
const label = (k: string) =>
  LABEL[k] ?? k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' ');
/**
 * Show the value of a field, with days as the app shows them.
 *
 * The `from` and `by` of a budget head, and the `date` of an entry, are days.
 *
 * @param v - The value, or null.
 * @returns The day as the app shows it, if the value is a day (YYYY-MM-DD).
 *   If not, the value without a change.
 */
const shown = (v: string | null) =>
  v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? isoDay(v) : v;
/**
 * Write the time of a moment in hours and minutes, for example "14:05".
 *
 * @param ms - The moment, in milliseconds.
 * @returns The time.
 */
const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });

/**
 * Tell what a record is, in words, from its fields.
 *
 * For example: "₹340.00 from Credit card, for Travel".
 *
 * @param type - The type of the record.
 * @param fields - The fields, with their values.
 * @returns The words, or empty text if the record has no name.
 */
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

/**
 * Tell one change to a field, in words.
 *
 * Examples: "Amount ₹340.00 → ₹430.00", "Note added: Airport cab", "Shares
 * changed".
 *
 * @param x - The change to the field.
 * @returns The line.
 * @throws Malformed if the old value is not text or null.
 */
function changeLine(x: FieldChange): string {
  const was =
    'from' in x ? readers.nullable(readers.str)(x.from, 'from') : undefined;
  const from = was === undefined ? undefined : shown(was);
  const to = shown(x.to);
  if (to === '' || from === '') return `${label(x.field)} changed`;
  if (from === null) return `${label(x.field)} added: ${to}`;
  return `${label(x.field)} ${from} → ${to}`;
}

/**
 * Tell about a refusal to restore a record, in words that tell what to do
 * first.
 *
 * The words come from "when it can't come back" on the board.
 *
 * @param e - The error.
 * @param kind - The name of the kind of record, in a sentence.
 * @returns The sentence.
 * @throws Malformed if the code of the error is not text.
 */
function restoreWhy(e: unknown, kind: string): string {
  const code = readers.opt(readers.str)(readers.isRec(e) ? e.code : undefined);
  if (code === 'account_closed')
    return `Its account is closed. Reopen it in Books, then restore this ${kind}.`;
  if (code === 'no_head')
    return `Its budget head was deleted. Restore that first, then this ${kind}.`;
  if (code === 'no_account')
    return `Its account was deleted, so this ${kind} cannot come back.`;
  if (code === 'not_allowed')
    return `Your role does not let you add a ${kind}, so you cannot restore one.`;
  if (code === 'not_deleted')
    return 'It is already back: someone restored it first.';
  if (code === 'bad_field' && kind === 'budget head')
    return "Its target's month comes before next month, when it would start again, so it cannot come back as it was.";
  if (code === 'offline') return 'You must have a connection to restore it.';
  return code && code !== 'not_restorable'
    ? `${changeWhy(code)}.`
    : sentence(e);
}

/**
 * Show the history screen of the record in the path.
 *
 * @param app - The app.
 * @returns The screen.
 */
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
  /**
   * Tell who made a change: "you", the name, or "someone".
   *
   * @param c - The change.
   * @returns The word or the name.
   */
  const who = (c: Change) => (c.by === me ? 'you' : (c.byName ?? 'someone'));
  /**
   * Show one line of the history.
   *
   * @param c - The change.
   * @param what - The text of the line.
   * @param extra - More text after the time.
   * @returns The row.
   */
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
        : null; // A budget head starts again.
    if (c.action === 'restore')
      return [
        row(c, 'Restored', from ? `. Its money starts ${isoDay(from)}` : ''),
      ];
    return c.fields.length
      ? c.fields.map(x => row(c, changeLine(x)))
      : [row(c, 'Changed')];
  });
  const restorable = h.deleted && RESTORABLE.includes(type) && may(app, type);
  /**
   * Restore the deleted record, then read the history again.
   *
   * If the restore fails, the screen tells why.
   */
  const restore = async () => {
    v.busy = true;
    app.error = '';
    app.requestUpdate();
    try {
      await call('restore', app.current, type, id);
      // Read the history again. Now it ends with Restored.
      v.loaded = undefined;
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
        ? html`<p class="help">A restore brings back ${brings || `this ${kind}`}${dated ? `, dated ${isoDay(dated)}` : ''}, as it was when it was deleted.${type === 'head' ? ' It starts again empty, and its money starts with next month.' : ''}</p>
      ${error(app.error)}
      <p><button class="pill" ?disabled=${v.busy || !app.online} @click=${restore}>Restore</button></p>
      ${app.online ? nothing : html`<p class="help">You must have a connection to restore it.</p>`}`
        : error(app.error)
    }`;
}

/**
 * Show the "History" link under the byline of a sheet, or on a page.
 *
 * The link opens the changes of the record on a screen of their own.
 *
 * @param app - The app.
 * @param type - The type of the record.
 * @param id - The ID of the record.
 * @returns The link.
 */
export const historyLink = (
  app: App,
  type: string,
  id: string
): TemplateResult =>
  html` <button class="link" type="button" @click=${() => {
    app.closeSheet();
    app.go(`/history/${type}/${id}`);
  }}>History</button>`;
