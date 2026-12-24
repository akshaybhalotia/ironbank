// Import (build.md, PR 7): ironbank's template or a bank's CSV, read on this device and never kept (16a). Pick the
// accounts; match a bank's columns once per account (4a), dates always asked (6a); check each row; save. Needs a connection.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../ironbank.ts';
import type * as wire from '../../wire.ts';
import {call, error, offline} from '../util.ts';
import {isoDay, localDay} from '../words.ts';
import {currencyName, formatAmount} from '../../money.ts';
import {
  type Columns,
  currencyIn,
  type DateFormat,
  type Decimal,
  dateFormats,
  decimalMarks,
  findPairs,
  findTable,
  guessColumns,
  isTemplate,
  type Known,
  type Layout,
  duplicates,
  MAX_ROWS,
  parseCsv,
  parseDate,
  readRows,
  type Row,
  type Table,
  template,
} from '../../statement.ts';
import {COLUMNS_NEEDED, TAGS_MAX} from '../../content.ts';
import {splitTags} from '../../content.ts';
import * as readers from '../../check.ts';

type Item = Row & {
  account: string;
  kind: string;
  head: string;
  keep: boolean;
  flag: string;
  pair: number | null;
  known: Known | null;
  join: boolean;
  open: boolean;
  given?: string; // the template's own kind, if it said one: pairing reads it, not the kind worked out from the sign
  noIncome?: string; // why money in can't be income here: it may still pair as a transfer
};
/** What the Import sheet holds as it goes: the step, the accounts, and the file as read. */
type ImportForm = {
  step: 'pick' | 'match' | 'check';
  chosen: string[];
  notice: string;
  table?: Table;
  cols?: Columns;
  savedCols?: Columns | null;
  items?: Item[];
  left?: number;
  unknown?: number;
  cut?: number;
  allTags?: string;
  saving?: number;
};
/** An entry the import saves. */
type PlannedEntry = {type: string; fields: wire.Fields};
/** A row joined with an entry recorded before, as one transfer. */
type PlannedJoin = {known: string; knownType: string; fields: wire.Fields};
/** An import of this workspace, as the Log reads it. */
type ImportRec = Result<'imports'>[number];
/** A Log row for an import, as far as its title goes. */
export type ImportRow = {
  action?: string;
  accountNames?: unknown;
  fields: Readonly<Record<string, unknown>>;
};

const LAYOUTS: Layout[] = ['two', 'signed', 'drcr'];
const DATE_FORMATS: DateFormat[] = ['dmy', 'mdy', 'ymd'];
const DECIMALS: Decimal[] = ['dot', 'comma'];
const optStr = readers.opt(readers.str);

/**
 * Read one of a few known words.
 *
 * @param list - The words it may be.
 * @param x - The value.
 * @param what - The name of the value, for the error.
 * @returns The value, as one of the words.
 * @throws Malformed if it is none of them.
 */
function oneOf<T extends string>(
  list: readonly T[],
  x: unknown,
  what: string
): T {
  const found = list.find(t => t === x);
  if (found === undefined)
    throw new readers.Malformed(`${what}: expected one of ${list.join(', ')}`);
  return found;
}

/**
 * Read an account's saved columns.
 *
 * @param c - The saved columns, as the engine keeps them, or null.
 * @returns The columns, or null if none are saved.
 * @throws Malformed if a field is of the wrong type.
 */
function readColumns(
  c: Readonly<Record<string, unknown>> | null
): Columns | null {
  if (!c) return null;
  return {
    amounts: oneOf(LAYOUTS, c.amounts, 'amounts'),
    names: Object.fromEntries(
      Object.entries(readers.rec(c.names, 'names')).map(([k, n]) => [
        k,
        readers.str(n, k),
      ])
    ),
    date_format: oneOf(DATE_FORMATS, c.date_format, 'date_format'),
    decimal:
      c.decimal === undefined
        ? undefined
        : oneOf(DECIMALS, c.decimal, 'decimal'),
  };
}

const KIND_WORD: Record<string, string> = {
  spend: 'Spend',
  refund: 'Refund',
  income: 'Income',
  transfer: 'Transfer',
};
const FORMAT_WORD = (f: DateFormat, example: string) => {
  const d = parseDate(example, f);
  return d ? `${example} is ${isoDay(d)}` : f;
};

export async function importSheet(app: App, accountId?: string): Promise<void> {
  const view = await call('importView', app.current).catch(() => null);
  if (!view) return;
  const accounts = view.accounts;
  const byId = (id: string) => accounts.find(a => a.id === id)!;
  const v: ImportForm = {
    step: 'pick',
    chosen:
      accountId && accounts.some(a => a.id === accountId)
        ? [accountId]
        : accounts.slice(0, 1).map(a => a.id),
    notice: '',
  };
  const today = localDay();

  const download = () => {
    const blob = new Blob([template(v.chosen.map(id => byId(id).name))], {
      type: 'text/csv',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'ironbank-template.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // A file chosen: the template goes straight to the check; a bank's file to matching, for one account.
  const read = async (file: File) => {
    app.error = '';
    v.notice = '';
    const t: Table | null = findTable(parseCsv(await file.text()));
    if (!t || !t.rows.length) {
      v.notice = 'This file has no rows to read. Is it a CSV?';
      app.requestUpdate();
      return;
    }
    if (t.rows.length > MAX_ROWS) {
      v.notice = `Up to ${MAX_ROWS.toLocaleString('en-IN')} rows an import: this file has ${t.rows.length.toLocaleString('en-IN')}. Split it, and import each part.`;
      app.requestUpdate();
      return;
    }
    v.table = t;
    if (isTemplate(t.header)) {
      v.cols = guessColumns(t.header);
      check();
      return;
    }
    if (v.chosen.length !== 1) {
      v.notice =
        "A bank's file is for one account: pick one, or use the template for several.";
      app.requestUpdate();
      return;
    }
    const a = byId(v.chosen[0]);
    const saved = readColumns(a.columns);
    const fits =
      saved && Object.values(saved.names).every(n => t.header.includes(n));
    v.cols =
      saved && fits
        ? {
            amounts: saved.amounts,
            names: {...saved.names},
            date_format: saved.date_format,
            decimal: saved.decimal ?? 'dot',
          }
        : guessColumns(t.header);
    v.savedCols = fits ? saved : null;
    v.step = 'match';
    app.requestUpdate();
  };

  const layouts: Array<[Columns['amounts'], string]> = [
    ['two', 'Out and in'],
    ['signed', 'Signed'],
    ['drcr', 'Dr/Cr beside it'],
  ];
  const decimals: Array<[Decimal, string]> = [
    ['dot', '1,234.50'],
    ['comma', '1.234,50'],
  ];

  // Matching (4a, 5a, 6a): which column is which, how amounts and dates are written; the first row read back.
  const match = (): TemplateResult => {
    const t = v.table!;
    const c = v.cols!;
    const a = byId(v.chosen[0]);
    const pick = (
      k: string,
      label: string
    ) => html`<label class="field"><span>${label}</span><select @change=${(
      ev: Event
    ) => {
      c.names[k] = readers.elementOf(ev.target, HTMLSelectElement).value;
      app.requestUpdate();
    }}>
      ${c.names[k] === undefined ? html`<option value="" selected disabled>Pick a column</option>` : nothing}
      ${t.header.filter(h => h !== '').map(h => html`<option ?selected=${c.names[k] === h}>${h}</option>`)}</select></label>`;
    const layout = (l: Columns['amounts']) => () => {
      c.amounts = l;
      for (const k of ['out', 'in', 'amount', 'drcr'])
        if (!COLUMNS_NEEDED[l].includes(k)) delete c.names[k];
      app.requestUpdate();
    };
    const dates = c.names.date
      ? dateFormats(
          t.rows.map(r => r.cells[t.header.indexOf(c.names.date)] ?? '')
        )
      : {possible: [] as DateFormat[], example: null};
    if (dates.possible.length && !dates.possible.includes(c.date_format))
      c.date_format = dates.possible[0];
    // How amounts mark decimals (review A.14): always asked, the file's likeliest picked, as dates are.
    const amountCells = ['out', 'in', 'amount']
      .map(k => t.header.indexOf(c.names[k] ?? '\0'))
      .filter(i => i >= 0)
      .flatMap(i => t.rows.map(r => r.cells[i] ?? ''));
    c.decimal ??= decimalMarks(amountCells)[0];
    const {rows} = readRows(t, c, a.minor);
    const first = rows[0];
    const look = first
      ? `${isoDay(first.date)}, ${first.note || 'no note'}, ${formatAmount(Math.abs(first.amount), a.currency, a.minor)} ${first.amount < 0 ? 'out' : 'in'}. Does that look right?`
      : 'No row reads as an entry yet: check the columns.';
    return html`<h2 class="title small">${a.name}: which column is which?</h2>
      <p class="sub-h">Amounts are in</p>
      <div class="seg" role="radiogroup" aria-label="Amounts are in">${layouts.map(
        ([l, w]) =>
          html`<label><input type="radio" name="amounts" .checked=${c.amounts === l} @change=${layout(l)}><span>${w}</span></label>`
      )}</div>
      <div class="group">${pick('date', 'Date')}
        ${c.amounts === 'two' ? html`${pick('out', 'Money out')}${pick('in', 'Money in')}` : pick('amount', 'Amount')}
        ${c.amounts === 'drcr' ? pick('drcr', 'Dr/Cr') : nothing}${pick('note', 'Note')}
        <label class="field"><span>Tags</span><select @change=${(ev: Event) => {
          const x = readers.elementOf(ev.target, HTMLSelectElement).value;
          if (x) c.names.tags = x;
          else delete c.names.tags;
          app.requestUpdate();
        }}>
          <option value="" ?selected=${c.names.tags === undefined}>No tags column</option>${t.header.filter(h => h !== '').map(h => html`<option ?selected=${c.names.tags === h}>${h}</option>`)}</select></label></div>
      ${c.names.tags !== undefined ? html`<p class="help">Several tags in one cell are split at ";" or ",".</p>` : nothing}
      <p class="sub-h">Dates are written as</p>
      ${
        dates.possible.length
          ? html`<div class="seg" role="radiogroup" aria-label="Dates are written as">${dates.possible.map(
              f =>
                html`<label><input type="radio" name="dates" .checked=${c.date_format === f} @change=${() => {
                  c.date_format = f;
                  app.requestUpdate();
                }}><span>${FORMAT_WORD(f, dates.example!)}</span></label>`
            )}</div>`
          : html`<p class="help">This column's dates don't read as dates.</p>`
      }
      <p class="sub-h">Amounts are written as</p>
      <div class="seg" role="radiogroup" aria-label="Amounts are written as">${decimals.map(
        ([d, w]) =>
          html`<label><input type="radio" name="decimal" .checked=${c.decimal === d} @change=${() => {
            c.decimal = d;
            app.requestUpdate();
          }}><span>${w}</span></label>`
      )}</div>
      <p class="help">${look}</p>
      ${error(app.error)}${offline(app, 'Importing needs')}
      <div class="actions"><button class="pill quiet" @click=${() => {
        v.step = 'pick';
        app.requestUpdate();
      }}>Back</button>
        <button class="pill" ?disabled=${app.busy || !first || !app.online} @click=${() =>
          app.run(async () => {
            const was = v.savedCols;
            const changed =
              !was ||
              was.amounts !== c.amounts ||
              was.date_format !== c.date_format ||
              (was.decimal ?? 'dot') !== c.decimal ||
              JSON.stringify(was.names) !== JSON.stringify(c.names);
            if (changed && view.may.columns)
              await call('saveColumns', app.current, a.id, c);
            check();
          })}>Next</button></div>`;
  };

  // The check (8a–11a, 17a): each row with its kind and budget head; likely duplicates and rows outside the account's
  // days start skipped; pairs offered as one transfer; kinds this role can't record left out.
  const check = () => {
    const t = v.table!;
    const c = v.cols!;
    const one = v.chosen.length === 1 ? byId(v.chosen[0]) : null;
    // Each row in its own account's decimals (review A.13).
    const minorNamed = (name: string) =>
      accounts.find(a => a.name.toLowerCase() === name.toLowerCase())?.minor ??
      2;
    const {rows, skipped} = readRows(t, c, one ? one.minor : minorNamed);
    // The file's currency, when its amounts say (17a).
    const amountCols = ['out', 'in', 'amount']
      .map(k => t.header.indexOf(c.names[k] ?? '\0'))
      .filter(i => i >= 0);
    const said = currencyIn(
      t.rows.flatMap(r => amountCols.map(i => r.cells[i] ?? ''))
    );
    const wrong =
      said && v.chosen.map(id => byId(id)).find(a => a.currency !== said);
    if (wrong) {
      v.step = 'pick';
      v.notice = `This file's amounts look like ${currencyName(said, true)}. ${wrong.name} is in ${currencyName(wrong.currency, true)}.`;
      app.requestUpdate();
      return;
    }
    const nameOf = new Map(accounts.map(a => [a.name.toLowerCase(), a.id]));
    const heads = view.heads;
    const headNamed = (n: string) =>
      heads.find(h => h.name.toLowerCase() === n.toLowerCase())?.id ?? '';
    const items: Item[] = [];
    let left = 0;
    let unknown = 0;
    for (const r of rows) {
      const account = r.account ? nameOf.get(r.account.toLowerCase()) : one?.id;
      if (!account || !v.chosen.includes(account)) {
        unknown++;
        continue;
      }
      const a = byId(account);
      let kind = r.kind ?? (r.amount < 0 ? 'spend' : 'income');
      if (r.kind === 'refund' && r.amount < 0) kind = 'spend';
      // Checked after pairing: money in may yet be a transfer's other half (review A.20).
      const noIncome = !view.may.income
        ? "your role can't record income"
        : view.main && a.currency !== view.main
          ? `its amount in ${currencyName(view.main, true)} is typed by hand: add it as income`
          : '';
      let head = r.head
        ? headNamed(r.head)
        : (view.noteHeads[r.note.trim().toLowerCase()] ?? '');
      if (head && heads.find(h => h.id === head)?.currency !== a.currency)
        head = '';
      items.push({
        ...r,
        account,
        kind,
        head,
        keep: true,
        flag: '',
        pair: null,
        known: null,
        join: true,
        open: false,
        given: r.kind,
        noIncome,
      });
    }
    const known: Known[] = view.known;
    const dup = duplicates(known);
    for (const it of items) {
      const a = byId(it.account);
      if (it.date < a.opened)
        [it.keep, it.flag] = [
          false,
          `Before ${a.name} starts (${isoDay(a.opened)}). Skipped.`,
        ];
      else if (it.date > today)
        [it.keep, it.flag] = [false, 'Dated in the future. Skipped.'];
      else {
        const d = dup.check(it);
        if (d)
          [it.keep, it.flag] = [
            false,
            `Maybe already in: ${formatAmount(Math.abs(d.amount), a.currency, a.minor)} on ${isoDay(d.date)}. Skipped.`,
          ];
      }
      dup.add(it); // every row counts as one before the next, skipped or not
    }
    const pairable = items.map((it, i) => ({it, i})).filter(({it}) => it.keep);
    for (const p of findPairs(
      pairable.map(({it}) => ({...it, kind: it.given})),
      known
    )) {
      // review A.15
      if ('out' in p) {
        const [o, n] = [pairable[p.out], pairable[p.in]];
        if (
          byId(o.it.account).currency !== byId(n.it.account).currency ||
          !view.may.transfer
        )
          continue;
        o.it.pair = n.i;
        n.it.pair = o.i;
        o.it.kind = n.it.kind = 'transfer';
      } else {
        const r = pairable[p.row];
        const k = known.find(x => x.id === p.known)!;
        const mayJoin =
          view.may.transfer &&
          (k.type === 'spend' ? view.may.joinSpend : view.may.joinIncome);
        if (
          !mayJoin ||
          byId(k.account)?.currency !== byId(r.it.account).currency
        )
          continue;
        r.it.known = k;
        r.it.kind = 'transfer';
      }
    }
    // Money in that stayed income, where income can't be recorded: left out, and the notice counts it.
    const out = new Set(
      items.flatMap((it, i) => (it.kind === 'income' && it.noIncome ? [i] : []))
    );
    left += out.size;
    const at = new Map<number, number>();
    items.forEach((item, i) => {
      if (!out.has(i)) at.set(i, at.size);
    });
    v.items = items
      .filter((item, i) => !out.has(i))
      .map(it => ({...it, pair: it.pair === null ? null : at.get(it.pair)!}));
    v.left = left;
    v.unknown = unknown + skipped.length;
    v.step = 'check';
    app.requestUpdate();
  };

  // Each row's tags, then those for every row (14a): those past TAGS_MAX are left off, and counted.
  const tagged = (own: string[]): {tags?: string[]} => {
    const all = [...new Set([...own, ...splitTags(v.allTags ?? '')])];
    if (all.length > TAGS_MAX) v.cut = (v.cut ?? 0) + all.length - TAGS_MAX;
    return all.length ? {tags: all.slice(0, TAGS_MAX)} : {};
  };
  const saving = () => {
    const items = v.items ?? [];
    v.cut = items.reduce((n, it) => n + (it.keep ? (it.cut ?? 0) : 0), 0);
    const entries: PlannedEntry[] = [];
    const joins: PlannedJoin[] = [];
    const done = new Set<number>();
    items.forEach((it, i) => {
      if (!it.keep || done.has(i)) return;
      const base: wire.Fields = {
        date: it.date,
        ...(it.note ? {note: it.note} : {}),
        ...tagged(it.tags ?? []),
      };
      const amount = Math.abs(it.amount);
      if (it.kind === 'transfer' && it.pair !== null && it.join) {
        const o = items[it.pair];
        done.add(it.pair);
        if (!o.keep) {
          entries.push(alone(it, base, amount));
          return;
        }
        Object.assign(base, tagged([...(it.tags ?? []), ...(o.tags ?? [])]));
        const [from, to] = it.amount < 0 ? [it, o] : [o, it];
        entries.push({
          type: 'transfer',
          fields: {
            from: from.account,
            to: to.account,
            amount,
            ...base,
            date: from.date,
          },
        });
        return;
      }
      if (it.kind === 'transfer' && it.known && it.join) {
        const k = it.known;
        const [from, to] =
          it.amount < 0 ? [it.account, k.account] : [k.account, it.account];
        joins.push({
          known: k.id,
          knownType: k.type,
          fields: {from, to, amount, ...base},
        });
        return;
      }
      entries.push(alone(it, base, amount));
    });
    return {entries, joins};
  };
  // A row on its own: money out a spend (or the refund it was marked as), money in income or a refund.
  const alone = (it: Item, base: wire.Fields, amount: number): PlannedEntry => {
    const kind =
      it.kind === 'transfer' ? (it.amount < 0 ? 'spend' : 'income') : it.kind;
    if (kind === 'income' && it.noIncome)
      throw new Error(
        `Money in on ${isoDay(it.date)} can't be saved as income (${it.noIncome}). Join it, or skip it`
      );
    if (kind === 'income')
      return {
        type: 'income',
        fields: {
          account: it.account,
          amount,
          kind: 'other',
          whose: view.me,
          ...base,
        },
      };
    if (kind === 'refund' && !it.head)
      throw new Error(`Give the refund on ${isoDay(it.date)} a budget head`);
    return {
      type: kind,
      fields: {
        account: it.account,
        amount,
        ...(it.head ? {head: it.head} : {}),
        ...base,
      },
    };
  };

  const save = () =>
    app.run(async () => {
      const plan = saving();
      const n = plan.entries.length + plan.joins.length;
      if (!n) throw new Error('No rows are kept: keep one, or cancel');
      v.saving = n;
      app.requestUpdate();
      const r = await call('saveImport', app.current, {
        accounts: v.chosen,
        ...plan,
      });
      v.saving = 0;
      if (r.done) app.closeSheet();
      else stopped(app);
    });

  const rowView = (it: Item): TemplateResult => {
    const items = v.items ?? [];
    const a = byId(it.account);
    const heads = view.heads.filter(h => h.currency === a.currency);
    const money = formatAmount(Math.abs(it.amount), a.currency, a.minor);
    const head = heads.find(h => h.id === it.head)?.name;
    const other =
      it.pair !== null
        ? byId(items[it.pair].account).name
        : it.known
          ? byId(it.known.account)?.name
          : null;
    const what = !it.keep
      ? it.flag
      : it.kind === 'transfer' && other
        ? it.join
          ? `Also on ${other}: joined as one transfer.`
          : `Also on ${other}: kept apart.`
        : it.kind === 'income'
          ? 'Income, Other, yours'
          : `${KIND_WORD[it.kind]}, ${head ? `on ${head}` : it.kind === 'refund' ? 'needs a budget head' : 'no budget head yet'}`;
    const toggle = () => {
      it.open = !it.open;
      app.requestUpdate();
    };
    const kinds =
      it.amount < 0
        ? ['spend']
        : [
            ...(view.may.income ? ['income'] : []),
            ...(view.may.refund ? ['refund'] : []),
          ];
    const icon =
      it.kind === 'transfer' && other ? 'swap' : it.amount > 0 ? 'in' : 'cart';
    return html`<button type="button" class="item" @click=${toggle} aria-expanded=${it.open}><span class="ico neutral"><ib-icon name=${icon}></ib-icon></span><span><span class="what">${it.note || 'No note'}</span><br>
        <span class="meta">${isoDay(it.date)}${v.chosen.length > 1 ? `, ${a.name}` : ''}. ${what}</span></span><span class="amt ${it.amount > 0 ? 'in' : ''}">${it.amount > 0 ? '+' : ''}${money}</span></button>
      ${
        it.open
          ? html`<div class="row-edit">
        ${
          other
            ? html`<label class="field switch"><span>Join as one transfer</span><input type="checkbox" role="switch" .checked=${it.join} @change=${(
                ev: Event
              ) => {
                it.join = readers.elementOf(
                  ev.target,
                  HTMLInputElement
                ).checked;
                if (it.pair !== null) items[it.pair].join = it.join;
                app.requestUpdate();
              }}><i></i></label>`
            : nothing
        }
        ${
          !(other && it.join) && kinds.length > 1
            ? html`<label class="field"><span>Kind</span><select @change=${(
                ev: Event
              ) => {
                it.kind = readers.elementOf(ev.target, HTMLSelectElement).value;
                app.requestUpdate();
              }}>
          ${kinds.map(k => html`<option value=${k} ?selected=${it.kind === k}>${KIND_WORD[k]}</option>`)}</select></label>`
            : nothing
        }
        ${
          !(other && it.join) && (it.kind === 'spend' || it.kind === 'refund')
            ? html`<label class="field"><span>Budget head</span><select @change=${(
                ev: Event
              ) => {
                it.head = readers.elementOf(ev.target, HTMLSelectElement).value;
                app.requestUpdate();
              }}>
          <option value="" ?selected=${!it.head}>No budget head yet</option>${heads.map(h => html`<option value=${h.id} ?selected=${h.id === it.head}>${h.name}</option>`)}</select></label>`
            : nothing
        }
        <label class="field switch"><span>Keep this row</span><input type="checkbox" role="switch" .checked=${it.keep} @change=${(
          ev: Event
        ) => {
          it.keep = readers.elementOf(ev.target, HTMLInputElement).checked;
          app.requestUpdate();
        }}><i></i></label>
      </div>`
          : nothing
      }`;
  };

  const render = (): TemplateResult => {
    if (v.step === 'match') return match();
    if (v.step === 'check') {
      const items = v.items ?? [];
      const {entries, joins} = (() => {
        try {
          return saving();
        } catch {
          return {entries: [1], joins: []}; // something to save, to say so
        }
      })();
      const n = entries.length + joins.length;
      const where =
        v.chosen.length === 1
          ? byId(v.chosen[0]).name
          : `${v.chosen.length} accounts`;
      return html`<h2 class="title small">${items.length} rows from ${where}</h2>
        ${v.left ? html`<div class="notice info"><i></i><p>${v.left} ${v.left === 1 ? 'row' : 'rows'} of money in ${v.left === 1 ? 'is' : 'are'} left out: ${view.may.income ? `income on an account not in ${currencyName(view.main ?? '', true)} needs its amount in ${currencyName(view.main ?? '', true)}, so add ${v.left === 1 ? 'it' : 'them'} by hand` : "your role can't record income"}.</p></div>` : nothing}
        ${v.unknown ? html`<p class="help">${v.unknown} ${v.unknown === 1 ? "line isn't an entry" : "lines aren't entries"} (no date or amount, or another account), so ${v.unknown === 1 ? "it's" : "they're"} left out.</p>` : nothing}
        <div class="group"><label class="field"><span>Tag every row with</span><input placeholder="Tags, split at ; or ," .value=${v.allTags ?? ''} @input=${(
          ev: Event
        ) => {
          v.allTags = readers.elementOf(ev.target, HTMLInputElement).value;
          app.requestUpdate();
        }}></label></div>
        ${v.cut ? html`<p class="help">${v.cut === 1 ? '1 tag is' : `${v.cut} tags are`} past the ${TAGS_MAX} an entry can have, so ${v.cut === 1 ? "it's" : "they're"} left off.</p>` : nothing}
        <div class="list">${items.map(rowView)}</div>
        ${v.saving ? html`<p class="help" role="status">Saving ${v.saving.toLocaleString('en-IN')} entries…</p>` : nothing}
        ${error(app.error)}${offline(app, 'Importing needs')}
        <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
          <button class="pill" ?disabled=${app.busy || !app.online || !n} @click=${save}>Save ${n.toLocaleString('en-IN')} ${n === 1 ? 'entry' : 'entries'}</button></div>`;
    }
    const toggle = (id: string) => () => {
      v.chosen = v.chosen.includes(id)
        ? v.chosen.filter(x => x !== id)
        : [...v.chosen, id];
      v.notice = '';
      app.requestUpdate();
    };
    return html`<h2 class="title small">Import</h2>
      <p class="sub-h">Into</p>
      <div class="chips" role="group" aria-label="Into">${accounts.map(a => html`<label><input type="checkbox" .checked=${v.chosen.includes(a.id)} @change=${toggle(a.id)}><span>${a.name}</span></label>`)}</div>
      ${v.notice ? html`<div class="notice info"><i></i><p>${v.notice}</p></div>` : nothing}
      <p class="help">Choose a bank's CSV, or use ironbank's template. The file is read on this device and isn't kept.</p>
      ${error(app.error)}${offline(app, 'Importing needs')}
      <div class="actions"><button class="pill quiet" ?disabled=${!v.chosen.length} @click=${download}>Download the template</button>
        <label class="pill file ${!v.chosen.length || !app.online ? 'off' : ''}">${v.notice ? 'Choose another file' : 'Choose a file'}<input type="file" accept=".csv,text/csv" hidden ?disabled=${!v.chosen.length || !app.online}
          @change=${(ev: Event) => {
            const f = readers.elementOf(ev.target, HTMLInputElement).files?.[0];
            readers.elementOf(ev.target, HTMLInputElement).value = '';
            if (f) void read(f);
          }}></label></div>`;
  };
  app.error = '';
  app.openSheet(render);
}

// The connection dropped part-way (12a): what's saved stays; Resume, here or on the Log, carries on.
function stopped(app: App): void {
  app.openSheet(
    () => html`<h2 class="title small">The import stopped</h2>
    <p>The connection dropped part-way. What's saved stays, and the rest waits on this device: Resume carries on, nothing saved twice.</p>
    ${error(app.error)}${offline(app, 'Importing needs')}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Later</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          if (await call('drain', app.current)) app.closeSheet();
        })}>Resume</button></div>`
  );
}

// The Log's notice for an import still to send from this device, and its row's words (2a, 3b, 12a, 15a).
export function importNotice(
  app: App,
  imports: readonly ImportRec[]
): TemplateResult | typeof nothing {
  const waiting = imports.filter(i => i.queued > 0);
  if (!waiting.length) return nothing;
  const [saved, rows] = waiting.reduce<[number, number]>(
    ([s, r], i) =>
      i.undone === null
        ? [s + Math.max(0, i.rows - i.queued - i.unsent), r + i.rows]
        : [s + i.saved, r + i.queued + i.saved],
    [0, 0]
  );
  return html`<div class="notice info"><i></i><p>Saved ${saved.toLocaleString('en-IN')} of ${rows.toLocaleString('en-IN')} rows.</p>
    <button class="link" ?disabled=${app.busy || !app.online} @click=${() => app.run(() => call('drain', app.current))}>Resume</button></div>`;
}

export const importing = (imp: ImportRec | undefined): boolean =>
  !!imp && imp.undone === null && imp.queued + imp.unsent > 0;

export function importTitle(r: ImportRow, imp: ImportRec | undefined): string {
  const into = readers.listOf(r.accountNames, readers.str).join(' and ');
  if (r.action === 'update') return `Undid an import into ${into}`;
  const n = readers.num(r.fields.rows).toLocaleString('en-IN');
  // Still saving only while this device has its rows queued or unsent; entries deleted since don't count (review A.23).
  if (imp && importing(imp))
    return `Importing into ${into}: ${Math.max(0, imp.rows - imp.queued - imp.unsent).toLocaleString('en-IN')} of ${n} entries so far`;
  return `Imported ${n} ${r.fields.rows === 1 ? 'entry' : 'entries'} into ${into}`;
}

// Undo this import? (15a): what goes, and what was changed since, which stays.
export async function undoSheet(
  app: App,
  importId: string,
  rows: number
): Promise<void> {
  const u = await call('undoView', app.current, importId).catch(() => null);
  if (!u) return;
  const gone = u.gone.length;
  const stay = u.stay;
  app.error = '';
  app.openSheet(
    () => html`<h2 class="title small">Undo this import?</h2>
    <p>${gone.toLocaleString('en-IN')} of its ${rows.toLocaleString('en-IN')} entries go.${stay.length ? ` ${stay.length === 1 ? 'This one was' : `These ${stay.length} were`} changed since, so ${stay.length === 1 ? 'it stays' : 'they stay'}:` : ''}</p>
    ${
      stay.length
        ? html`<div class="list">${stay.map(
            e => html`<div class="item"><span class="ico neutral"><ib-icon name="cart"></ib-icon></span><span><span class="what">${optStr(e.note, 'note') || 'No note'}</span><br>
      <span class="meta">${e.why === 'joined' ? 'Joined with an entry recorded before' : `Changed by ${e.changedBy === app.me?.userId?.replaceAll('-', '') ? 'you' : (e.changedByName ?? 'a member')}`}</span></span><span class="amt">${formatAmount(readers.num(e.amount, 'amount'), readers.str(e.currency, 'currency'), readers.num(e.minor, 'minor'))}</span></div>`
          )}</div>`
        : nothing
    }
    ${error(app.error)}${offline(app, 'Undoing an import needs')}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Keep it</button>
      <button class="pill danger" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          const r = await call('undoImport', app.current, importId);
          if (r.done) app.closeSheet();
          else stopped(app);
        })}>Undo the import</button></div>`
  );
}

// Imported spends still without a budget head (14a): one list, chips for the recent heads.
export async function headlessSheet(app: App): Promise<void> {
  // Loaded once; a row given its head leaves the list here, with no reload (review C.4.7).
  const [waiting, view] = await Promise.all([
    call('headless', app.current),
    call('importView', app.current),
  ]).catch((): [null, null] => [null, null]);
  if (!waiting || !view) return;
  const d = {
    rows: waiting.rows,
    recent: waiting.recent,
    heads: view.heads,
  };
  type HeadlessRow = (typeof d.rows)[number];
  let offer: {
    head: (typeof d.heads)[number];
    rows: HeadlessRow[];
    note: string;
  } | null = null; // the same head for the other rows with this note
  const given = (ids: string[], head: string) => {
    d.rows = d.rows.filter(r => !ids.includes(r.id));
    d.recent = [head, ...d.recent.filter(x => x !== head)].slice(0, 6);
    if (!d.rows.length) app.closeSheet();
  };
  const give = (e: HeadlessRow, head: string) =>
    app.run(async () => {
      await call('giveHead', app.current, [e.id], head);
      given([e.id], head);
      const note = optStr(e.note, 'note');
      const same = note
        ? d.rows.filter(r => r.note === note && r.currency === e.currency)
        : [];
      offer =
        same.length && note
          ? {head: d.heads.find(x => x.id === head)!, rows: same, note}
          : null;
    });
  const giveAll = () =>
    app.run(async () => {
      const o = offer!;
      await call(
        'giveHead',
        app.current,
        o.rows.map(r => r.id),
        o.head.id
      );
      offer = null;
      given(
        o.rows.map(r => r.id),
        o.head.id
      );
    });
  app.error = '';
  app.openSheet(
    () => html`<h2 class="title small">Needs a budget head</h2>
    ${error(app.error)}${offline(app, 'Budget heads need')}
    ${
      offer
        ? html`<div class="notice info"><i></i><p>${offer.rows.length === 1 ? '1 other row is' : `${offer.rows.length} other rows are`} noted "${offer.note}".</p>
      <button class="link" ?disabled=${app.busy} @click=${giveAll}>Give ${offer.rows.length === 1 ? 'it' : 'them'} ${offer.head.name} too</button></div>`
        : nothing
    }
    <div class="list">${d.rows.map(e => {
      const heads = d.heads.filter(h => h.currency === e.currency);
      const recent = d.recent
        .map(id => heads.find(h => h.id === id))
        .filter(h => h !== undefined);
      return html`<div class="item"><span class="ico neutral"><ib-icon name="cart"></ib-icon></span><span><span class="what">${optStr(e.note, 'note') || 'No note'}</span><br><span class="meta">${isoDay(readers.str(e.date, 'date'))}. From ${e.accountName}</span></span><span class="amt">${formatAmount(readers.num(e.amount, 'amount'), readers.str(e.currency, 'currency'), readers.num(e.minor, 'minor'))}</span></div>
        <div class="chips">${recent.map(h => html`<button type="button" class="chip" ?disabled=${app.busy || !app.online} @click=${() => give(e, h.id)}>${h.name}</button>`)}
          <select class="chip" aria-label="More heads" @change=${(
            ev: Event
          ) => {
            const id = readers.elementOf(ev.target, HTMLSelectElement).value;
            if (id) void give(e, id);
          }}>
            <option value="" selected>More heads</option>${heads.map(h => html`<option value=${h.id}>${h.name}</option>`)}</select></div>`;
    })}</div>
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Done</button></div>`
  );
}
