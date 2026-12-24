// The Log (build.md, Step 2): everything in a workspace, newest first, as this device holds it. A dot marks what others
// did since the Log was last shown here. Filters by kind, account, person, budget head and month, and search from one letter, in any script:
// exact matches, then word starts, then the rest, newest first in each. It all runs on the device.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, error, loadOnce, marked, screenState, sentence} from '../util.ts';
import type {Result} from '../../ironbank.ts';
import type {FieldsOut} from '../../engine.ts';
import {monthName, monthStart} from '../../months.ts';
import {loadStickers, sticker, type Stickers} from '../stickers.ts';
import {
  dayLabel,
  incomeKind,
  initial,
  isPreset,
  isoDay,
  kindLine,
  matchRank,
  monthOf,
  monthWord,
  movedTitle,
  roleLabel,
  localDay,
  wsName,
} from '../words.ts';
import {currencyName, formatAmount, minorUnits} from '../../money.ts';
import {addLabel, addList, entrySheet, may, mayAdd, meHex} from './entries.ts';
import {moveSheet, ordinal, spendSheet} from './budget.ts';
import {startAdding} from './books.ts';
import {termsChange} from './loans.ts';
import {emiSheet} from './emis.ts';
import {importNotice, importTitle, importing, undoSheet} from './imports.ts';
import {RESTORABLE} from '../../content.ts';
import {dayChange} from '../../alerts.ts';
import {debtWords} from './debts.ts';
import {howOften, ruleName, waitingCards, type WaitingDue} from './repeat.ts';
import {viewBar, type Numbers} from '../views.ts';
import * as readers from '../../check.ts';

const PAGE = 100;
/** What the Log can be filtered by, each kept in the address. */
type Filter = 'q' | 'kind' | 'account' | 'person' | 'head' | 'month' | 'tag';
const FILTERS: Filter[] = [
  'q',
  'kind',
  'account',
  'person',
  'head',
  'month',
  'tag',
];
const optStr = readers.opt(readers.str);
const optNum = readers.opt(readers.num);

/** The Log as the engine gives it. */
type LogData = Result<'log'>;
/** One row of the Log. */
type Row = LogData['rows'][number];
/** The names the Log knows members by. */
type Names = LogData['names'];
/** An account the Log names: Home's own, or a member's by what Home calls it. */
type LogAccount = {
  id: string;
  name: string;
  currency: string;
  minor: number;
  member?: boolean;
  lentTo?: string;
};
/** A budget head the Log names. */
type LogHead = Result<'budget'>['heads'][number];
/** The Log's state: its filters, what it loaded, and each row's words and month, worked out once per load. */
type LogState = Record<Filter, string> & {
  loaded?: number;
  shown: number;
  log?: LogData;
  accounts?: LogAccount[];
  budget?: Result<'budget'>;
  imports?: Result<'imports'>;
  waiting?: WaitingDue[];
  stickers?: Stickers;
  seen?: number;
  saidFor?: LogData;
  said?: Map<Row, Words>;
  searchable?: Map<Row, string[]>;
  monthsFor?: LogData;
  monthsDay?: unknown;
  rowMonth?: Map<Row, string | null>;
  rowMonths?: string[];
  scrolled?: string;
};
const state = screenState<LogState>(() => {
  // The filters live in the address (a wide view's cell sets a head and a month; a saved view all of them: step 6).
  const asked = new URLSearchParams(location.search);
  const get = (k: Filter) => asked.get(k) ?? '';
  return {
    q: get('q'),
    kind: get('kind'),
    account: get('account'),
    person: get('person'),
    head: get('head'),
    month: get('month'),
    tag: get('tag'),
    shown: PAGE,
  };
});

/**
 * Keep only the ids among some fields' values: strings that aren't empty.
 *
 * @param xs - The values.
 * @returns The ids.
 */
const idsIn = (...xs: unknown[]): string[] =>
  xs.filter((x): x is string => typeof x === 'string' && x !== '');

/**
 * A budget head's own fields, as kindLine and money read them.
 *
 * @param f - The head's fields.
 * @returns The fields, with its kind, currency and minor read.
 */
const headWords = (f: FieldsOut) => ({
  ...f,
  kind: readers.str(f.kind, 'kind'),
  currency: readers.str(f.currency, 'currency'),
  minor: readers.num(f.minor, 'minor'),
});

const KIND_FILTERS: Array<[key: string, label: string, types: string[]]> = [
  ['', 'All kinds', []],
  ['spend', 'Spends', ['spend']],
  ['refund', 'Refunds', ['refund']],
  ['move', 'Moves', ['move']],
  ['transfer', 'Transfers', ['transfer', 'moved']],
  ['income', 'Income', ['income']],
  ['emi', 'EMIs', ['emi']],
  ['correction', 'Corrections', ['correction']],
  ['import', 'Imports', ['import']],
  [
    'account',
    'Accounts',
    ['account', 'workspace', 'reconcile', 'shared', 'leftover'],
  ],
  ['member', 'Members', ['member']],
  ['debt', 'Debts', ['debt', 'settle']],
  ['model', 'Budget changes', ['model']],
];

async function load(app: App): Promise<void> {
  try {
    const [logData, own, members, budget, imports, waiting] = await Promise.all(
      [
        call('log', app.current, localDay()),
        call('accounts', app.current),
        call('memberAccounts', app.current),
        call('budget', app.current, localDay()),
        call('imports', app.current),
        call('waitingDues', app.current),
      ]
    );
    const v = state(app);
    v.waiting = waiting;
    v.stickers = await loadStickers(app);
    const accounts: LogAccount[] = [
      ...own.map(a => ({
        id: a.id,
        name: a.name,
        currency: a.currency,
        minor: a.minor,
        lentTo: optStr(a.lent_to, 'lent_to'),
      })),
      ...members.map(m => ({...m, name: m.label})),
    ]; // members' accounts by what Home calls them
    const now = state(app);
    Object.assign(now, {
      log: logData,
      accounts,
      budget,
      imports,
      seen: now.seen ?? logData.seen,
    });
    void call('markLogSeen', app.current, logData.applied); // the dot stays for this visit, then clears
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

// First entry in place of On track, the month a workspace's first spend comes (8a).
const logSticker = (app: App) => {
  const s = state(app).stickers;
  return html`${s?.firstEntry ? sticker('first_entry', `log-${app.current}`, 'coin') : s?.onTrack ? sticker('on_track', `log-${app.current}`) : nothing}${s?.backedUp ? sticker('backed_up', `log-b-${app.current}`) : nothing}`;
};

export function log(app: App): TemplateResult {
  const v = state(app);
  loadOnce(v, app, () => void load(app));
  const data = v.log;
  if (!data) return html`${error(app.error)}`;
  const me = meHex(app);
  const {rows, names} = data;
  const add = () => addList(app, () => startAdding(app));
  const fab = mayAdd(app)
    ? html`<button class="pill fab" @click=${add}><ib-icon name="plus"></ib-icon>${addLabel(app)}</button>`
    : nothing;
  if (!rows.length) {
    return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">Nothing here yet${v.stickers?.on && !v.stickers.firstEntry ? sticker('fresh_page', `log-empty-${app.current}`) : nothing}</h1>
      <p>What anyone in ${wsName(app.workspace)} adds or changes shows up here.</p>${error(app.error)}</div>${fab}`;
  }
  const accounts = new Map((v.accounts ?? []).map(a => [a.id, a]));
  const heads = new Map((v.budget?.heads ?? []).map(h => [h.id, h]));
  const groups = v.budget?.groups ?? [];
  const who = (id: string | null) =>
    id === me ? 'you' : (names[id ?? '']?.name ?? 'someone');
  let said = v.said;
  if (v.saidFor !== data || !said) {
    // each row's words once per load, not on every keystroke
    v.saidFor = data;
    said = v.said = new Map(
      rows.map(r => [r, describe(r, accounts, heads, who, data.roles, app)])
    );
    v.searchable = new Map();
  }
  const words = said;
  const found = (v.searchable ??= new Map());
  const searchable = (r: Row): string[] => {
    let w = found.get(r);
    if (!w) {
      w = searchWords(r, words.get(r)!, accounts, heads, names);
      found.set(r, w);
    }
    return w;
  };
  const types = KIND_FILTERS.find(k => k[0] === v.kind)![2];
  const people = [...new Set(rows.map(r => r.by))];
  const day = v.budget?.monthDay ?? null;
  let rowMonth = v.rowMonth;
  if (v.monthsFor !== data || v.monthsDay !== day || !rowMonth) {
    // each row's month once per load, not on every keystroke (review C.4.6)
    [v.monthsFor, v.monthsDay] = [data, day];
    rowMonth = v.rowMonth = new Map(
      rows.map(r => {
        const d = optStr((r.now ?? r.fields)?.date);
        return [
          r,
          d && day !== null ? monthName(monthStart(d, day), day) : null,
        ];
      })
    );
    v.rowMonths = [
      ...new Set([...rowMonth.values()].filter((m): m is string => Boolean(m))),
    ];
  }
  const monthsByRow = rowMonth;
  const monthOfRow = (r: Row): string | null => monthsByRow.get(r) ?? null;
  const months = [
    ...new Set([...(v.rowMonths ?? []), ...(v.month ? [v.month] : [])]),
  ]
    .toSorted()
    .toReversed();
  let list = rows.filter(
    r =>
      words.get(r)!.meta &&
      (!types.length || types.includes(r.type)) &&
      (!v.account || accountsOf(r).includes(v.account)) &&
      (!v.person || r.by === v.person || r.member === v.person) &&
      (!v.head || headsOf(r).includes(v.head)) &&
      (!v.month || monthOfRow(r) === v.month) &&
      (!v.tag || tagsOf(r).includes(v.tag))
  );
  const q = v.q.trim();
  if (q) {
    const ranked = list
      .map(r => ({
        r,
        rank: Math.min(...searchable(r).map(w => matchRank(q, w) ?? 9)),
      }))
      .filter(x => x.rank < 9);
    list = ranked
      .toSorted((a, b) => a.rank - b.rank || b.r.seq - a.r.seq)
      .map(x => x.r);
  }
  // Opened at one change (from a notification): far enough down to show it, then scrolled to it.
  const at = location.hash.match(/^#log-(\d+)$/)?.[1];
  const index = at ? list.findIndex(r => r.seq === Number(at)) : -1;
  if (index >= v.shown) v.shown = index + 1;
  if (at && v.scrolled !== at) {
    v.scrolled = at;
    requestAnimationFrame(() =>
      document.getElementById(`log-${at}`)?.scrollIntoView({block: 'center'})
    );
  }
  const shown = list.slice(0, v.shown);
  const set = (k: Filter) => (e: Event) => {
    v[k] = readers.elementOf(e.target, HTMLInputElement).value;
    v.shown = PAGE;
    const p = new URLSearchParams(location.search);
    if (v[k]) p.set(k, v[k]);
    else p.delete(k);
    history.replaceState(
      null,
      '',
      `${location.pathname}${p.size ? `?${p}` : ''}`
    );
    app.requestUpdate();
  };
  const tags = [
    ...new Set([...rows.flatMap(tagsOf), ...(v.tag ? [v.tag] : [])]),
  ].toSorted();
  let last = '';
  return html`<div class="head-row"><div><h1 class="title">Log${logSticker(app)}</h1><p class="lede">Everything in ${wsName(app.workspace)}, newest first</p></div>
      ${mayAdd(app) ? html`<button class="pill add" @click=${add}><ib-icon name="plus"></ib-icon>${addLabel(app)} <kbd>N</kbd></button>` : nothing}</div>
    <div class="findbar">
      <label class="search"><ib-icon name="search"></ib-icon><input id="log-search" type="search" aria-label="Search the Log" placeholder="Search the Log" .value=${v.q} @input=${set('q')}><kbd>/</kbd></label>
      <select class="fchip" aria-label="Kind" @change=${set('kind')}>${KIND_FILTERS.map(([key, label]) => html`<option value=${key} ?selected=${v.kind === key}>${label}</option>`)}</select>
      <select class="fchip" aria-label="Account" @change=${set('account')}><option value="">All accounts</option>${[...accounts.values()].map(a => html`<option value=${a.id} ?selected=${v.account === a.id}>${a.name}</option>`)}</select>
      <select class="fchip" aria-label="Person" @change=${set('person')}><option value="">Everyone</option>${people.filter((p): p is string => Boolean(p)).map(p => html`<option value=${p} ?selected=${v.person === p}>${p === me ? 'You' : `${names[p]?.name ?? 'A member'}${names[p]?.username ? ' (username)' : ''}`}</option>`)}</select>
      ${
        groups.some(g => g.heads.length)
          ? html`<select class="fchip" aria-label="Budget head" @change=${set('head')}><option value="">All budget heads</option>${groups
              .filter(g => g.heads.length)
              .map(
                g => html`<optgroup label=${g.name}>
        ${g.heads.map(h => html`<option value=${h.id} ?selected=${v.head === h.id}>${h.name}</option>`)}</optgroup>`
              )}</select>`
          : nothing
      }
      ${months.length ? html`<select class="fchip" aria-label="Month" @change=${set('month')}><option value="">Every month</option>${months.map(m => html`<option value=${m} ?selected=${v.month === m}>${monthOf(m)}</option>`)}</select>` : nothing}
      ${tags.length ? html`<select class="fchip" aria-label="Tag" @change=${set('tag')}><option value="">Any tag</option>${tags.map(t => html`<option value=${t} ?selected=${v.tag === t}>#${t}</option>`)}</select>` : nothing}
    </div>
    ${
      FILTERS.some(k => v[k]) ||
      new URLSearchParams(location.search).get('view')
        ? viewBar(app, {
            name: 'Log',
            csv: (): Numbers => ({
              columns: [
                'When',
                'Date',
                'What',
                'Details',
                'Amount',
                'Note',
                'Tags',
              ],
              rows: list.map(r => {
                const w = words.get(r)!;
                return [
                  new Date(r.at).toISOString(),
                  optStr(r.fields?.date) ?? '',
                  w.title,
                  w.meta,
                  w.amount,
                  w.note,
                  tagsOf(r).join(';'),
                ];
              }),
            }),
          })
        : nothing
    }
    ${importNotice(app, v.imports ?? [])}
    ${waitingCards(
      app,
      v.waiting ?? [],
      d => confirmWaiting(app, d),
      () => {
        v.loaded = undefined;
      }
    )}
    ${q ? html`<p class="help" role="status">${list.length ? `${list.length} found` : 'Nothing found'}</p>` : nothing}
    ${shown.map(r => {
      const label = q ? '' : dayLabel(r.at);
      const head =
        label && label !== last ? html`<p class="day">${label}</p>` : nothing;
      last = label || last;
      return html`${head}${logRow(app, r, words.get(r)!, v.seen !== undefined && r.seq > v.seen && r.by !== me, me, names, q)}`;
    })}
    ${
      list.length > shown.length
        ? html`<p><button class="pill quiet wide" @click=${() => {
            v.shown += PAGE;
            app.requestUpdate();
          }}>Show older</button></p>`
        : nothing
    }
    ${error(app.error)}${fab}`;
}

/** A row's words: its title, second line, amount, the amount's look, and its note. */
type Words = {
  title: string;
  meta: string;
  amount: string;
  cls: string;
  note: string;
};

function logRow(
  app: App,
  r: Row,
  w: Words,
  dot: boolean,
  me: string | null,
  names: Names,
  q: string
): TemplateResult {
  const face =
    r.type === 'over'
      ? '!'
      : r.type === 'member'
        ? (names[r.member ?? '']?.name ?? '?')
        : r.by === me
          ? 'Y'
          : (names[r.by ?? '']?.name ?? '?');
  const tagged = [r.type === 'member' ? r.member : null, r.by].some(
    id => id && id !== me && names[id]?.username
  ); // a name the server supplied
  const id = r.id ?? '';
  const f = r.fields ?? {};
  const live =
    ['transfer', 'income', 'spend', 'refund', 'emi'].includes(r.type) &&
    r.action !== 'delete' &&
    !r.gone;
  const added = names[r.addedBy ?? ''];
  const opened = {
    ...r.now,
    id,
    by: r.addedBy,
    at: r.addedAt,
    byName: added?.name,
    byIsUsername: added?.username,
    unsent: r.unsent && r.action === 'create',
  };
  const type = r.type;
  const edit =
    live && may(app, type, 'update')
      ? () =>
          void (type === 'spend' || type === 'refund'
            ? spendSheet(app, type, opened)
            : type === 'emi'
              ? emiSheet(app, readers.str(r.now?.loan, 'loan'), {e: opened})
              : entrySheet(app, type, opened))
      : type === 'import' &&
          r.action === 'create' &&
          may(app, 'import', 'update') &&
          importOf(app, id)?.undone === null &&
          !importing(importOf(app, id))
        ? () => void undoSheet(app, id, readers.num(f.rows, 'rows'))
        : type === 'move' && r.action === 'create' && !r.gone && !r.unsent
          ? () =>
              void moveSheet(app, {
                ...f,
                id,
                by: r.by,
                at: r.at,
                byName: names[r.by ?? '']?.name,
              })
          : r.action === 'delete' && RESTORABLE.includes(r.type) && !r.unsent
            ? () => app.go(`/history/${r.type}/${r.id}`) // its history, ending in Restore
            : (r.type === 'debt' || r.type === 'settle') && !r.gone
              ? () => app.go('/books') // Between members
              : r.type === 'rule'
                ? () => app.go(`/repeating/${r.id}`)
                : null;
  const inner = html`<span class="face ${r.by === me ? 'me' : ''}">${initial(face)}</span>
    <span><span class="what">${dot ? html`<i class="nd" aria-label="New"></i>` : nothing}${marked(w.title, q)}${r.type === 'spend' && r.action === 'create' && r.id === state(app).stickers?.firstEntry ? sticker('first_entry', `entry-${r.id}`, 'coin') : nothing}</span>${tagged ? html`<span class="tag">Username</span>` : nothing}
      <span class="meta">${w.meta}${w.note ? html`. Note: ${marked(w.note, q)}` : nothing}</span>${
        tagsOf(r).length
          ? html`<span class="meta tags-line">${tagsOf(r)
              .map(t => `#${t}`)
              .join(' ')}</span>`
          : nothing
      }</span>
    <span class="amt ${w.cls}">${w.amount}</span>`;
  return edit
    ? html`<button class="item log-row" id="log-${r.seq}" @click=${edit}>${inner}</button>`
    : html`<div class="item log-row" id="log-${r.seq}">${inner}</div>`;
}

// An entry's tags as the change left it (step 6, part 2).
const tagsOf = (r: Row): string[] =>
  readers.listOf((r.now ?? r.fields)?.tags ?? [], readers.str);

const importOf = (app: App, id: string) =>
  (state(app).imports ?? []).find(i => i.id === id);

const money = (
  units: number,
  a: {currency: string; minor: number} | undefined
) => (a ? formatAmount(units, a.currency, a.minor) : '');

// A row's words: the entry first, then what happened to it and who did it. A rule's entry says it repeats (10a).
function describe(
  r: Row,
  accounts: Map<string, LogAccount>,
  heads: Map<string, LogHead>,
  who: (id: string | null) => string,
  roles: Record<string, string>,
  app: App
): Words {
  if (r.type === 'rule') return ruleWords(r, who(r.by));
  const out = describeEntry(r, accounts, heads, who, roles, app);
  if (r.repeat && r.action === 'create' && out.meta)
    out.meta = out.meta.replace(
      /, added by [^.]*/,
      `, repeating: ${ruleName(r.repeat)}. ${r.repeat.ask ? `Confirmed by ${who(r.by)}` : 'Posted by itself'}`
    );
  return out;
}

// A rule's own rows: set up, a date changed, stopped (and why), deleted, restored.
function ruleWords(r: Row, by: string): Words {
  const x = r.repeat;
  const f = r.fields ?? {};
  const changed = r.changed ?? [];
  const out: Words = {
    title: x ? ruleName(x) : 'A repeating entry',
    meta: '',
    amount: '',
    cls: '',
    note: '',
  };
  out.meta =
    r.action === 'create'
      ? `Repeating, set up by ${by}. ${x ? howOften(x) : ''}${f.follows ? '. Carries on an earlier rule' : ''}`
      : r.action === 'delete'
        ? `Repeating, deleted by ${by}`
        : r.action === 'restore'
          ? `Repeating, restored by ${by}`
          : changed.includes('failed')
            ? `Repeating stopped: it didn't post on ${isoDay(readers.str(readers.rec(f.failed, 'failed').due, 'due'))}`
            : changed.includes('ends')
              ? `Repeating, stopped by ${by} from ${isoDay(readers.str(f.ends, 'ends'))}`
              : changed.includes('once')
                ? `Repeating, a date changed by ${by}`
                : `Repeating, changed by ${by}`;
  return out;
}

function describeEntry(
  r: Row,
  accounts: Map<string, LogAccount>,
  heads: Map<string, LogHead>,
  who: (id: string | null) => string,
  roles: Record<string, string>,
  app: App
): Words {
  const f = r.fields ?? {};
  const was = r.was ?? {};
  const changed = r.changed ?? [];
  const id = r.id ?? '';
  // A field as text or a number, if it's there; a field that must be there, read as such.
  const s = (k: string) => optStr(f[k], k);
  const n = (k: string) => readers.num(f[k], k);
  const by = who(r.by);
  const headName = (h?: string) => heads.get(h ?? '')?.name ?? 'A budget head';
  const out: Words = {
    title: '',
    meta: '',
    amount: '',
    cls: '',
    note: s('note') ?? '',
  };
  const date = s('date');
  const dated =
    date && date !== localDay(new Date(r.at)) ? `. Dated ${isoDay(date)}` : '';
  const name = (a?: string) => accounts.get(a ?? '')?.name ?? 'An account';
  // A delete that can still be undone says so, for whoever may add one.
  const restore =
    r.action === 'delete' &&
    r.gone &&
    RESTORABLE.includes(r.type) &&
    !r.unsent &&
    may(app, r.type)
      ? '. Restore'
      : '';
  if (r.type === 'import') {
    // one row for an import (2a), without the file's name (3b); its undo a row too (15a)
    const imp = importOf(app, id);
    out.title = importTitle({...r, fields: f}, imp);
    const undone =
      r.action === 'create' && imp?.undone !== null && imp?.undone !== undefined
        ? `. Undone, ${imp.undone} of ${n('rows')}`
        : '';
    const undo =
      r.action === 'create' &&
      !undone &&
      may(app, 'import', 'update') &&
      !importing(imp)
        ? '. Undo this import'
        : ''; // not while saving (review A.17)
    out.meta = `By ${by}${undone}${undo}`;
    return out;
  }
  if (r.type === 'emi') {
    // "EMI for Car loan", or received, "EMI from Cousin" (14a)
    const loan = accounts.get(s('loan') ?? '');
    const paid = f.head !== undefined;
    out.title = paid
      ? `EMI for ${name(s('loan'))}`
      : `EMI from ${loan?.lentTo ?? name(s('loan'))}`;
    out.amount = `${paid ? '' : '+'}${money(n('amount'), loan)}`;
    out.cls = r.action === 'delete' ? 'gone-amt' : paid ? '' : 'in';
    out.meta =
      r.action === 'create'
        ? `EMI, added by ${by}`
        : r.action === 'delete'
          ? `EMI, deleted by ${by}`
          : r.action === 'restore'
            ? `EMI, restored by ${by}`
            : `Changed by ${by}`;
    if (r.action === 'update' && was.amount !== undefined)
      out.meta += `. Was ${money(readers.num(was.amount, 'amount'), loan)}`;
    out.meta += `. ${paid ? 'From' : 'Into'} ${name(s('account'))}${paid ? `, on ${headName(s('head'))}` : ''}. Principal ${money(n('principal'), loan)}, interest ${money(n('amount') - n('principal'), loan)}`;
    out.meta += dated + restore;
    return out;
  }
  if (r.type === 'transfer' || r.type === 'income') {
    const transfer = r.type === 'transfer';
    const from = accounts.get((transfer ? s('from') : s('account')) ?? '');
    out.title = transfer
      ? accounts.get(s('from') ?? '')?.member
        ? `From ${name(s('from'))}`
        : `To ${name(s('to'))}`
      : incomeKind(s('kind') ?? '');
    out.amount = `${transfer ? '' : '+'}${money(n('amount'), from)}`;
    out.cls = r.action === 'delete' ? 'gone-amt' : transfer ? '' : 'in';
    const kind = transfer ? 'Transfer' : 'Income';
    out.meta =
      r.action === 'create'
        ? `${kind}, added by ${by}`
        : r.action === 'delete'
          ? `${kind}, deleted by ${by}`
          : r.action === 'restore'
            ? `${kind}, restored by ${by}`
            : `Changed by ${by}`;
    if (r.action === 'update' && was.amount !== undefined)
      out.meta += `. Was ${transfer ? '' : '+'}${money(readers.num(was.amount, 'amount'), from)}`;
    if (transfer && f.head) out.meta += `. For ${headName(s('head'))}`; // a long-term head's money (version 10)
    out.meta += dated + restore;
  } else if (r.type === 'spend' || r.type === 'refund') {
    const spend = r.type === 'spend';
    const a = accounts.get(s('account') ?? '');
    const kind = spend ? 'Spend' : 'Refund';
    out.title = headName(s('head'));
    out.amount = `${spend ? '' : '+'}${money(n('amount'), a)}`;
    out.cls = r.action === 'delete' ? 'gone-amt' : spend ? '' : 'in';
    out.meta = r.unsent
      ? r.action === 'create'
        ? 'Not sent yet'
        : r.action === 'delete'
          ? `${kind}, deleted, not sent yet`
          : 'Changed, not sent yet'
      : r.action === 'create'
        ? `${kind}, added by ${by}`
        : r.action === 'delete'
          ? `${kind}, deleted by ${by}`
          : r.action === 'restore'
            ? `${kind}, restored by ${by}`
            : `Changed by ${by}`;
    if (r.action === 'update' && was.amount !== undefined)
      out.meta += `. Was ${spend ? '' : '+'}${money(readers.num(was.amount, 'amount'), a)}`;
    out.meta += `. ${spend ? 'From' : 'Into'} ${name(s('account'))}${dated}${restore}`;
  } else if (r.type === 'move') {
    const [to, fromHead] = [s('to'), s('from')];
    const h = heads.get(to ?? fromHead ?? '');
    out.title = to ? `Into ${headName(to)}` : `Out of ${headName(fromHead)}`;
    out.amount = money(n('amount'), h);
    out.cls = r.action === 'delete' ? 'gone-amt' : '';
    const other = to
      ? fromHead
        ? headName(fromHead)
        : 'Not yet given to a budget head'
      : 'Not yet given to a budget head';
    out.meta =
      r.action === 'delete'
        ? `Move, deleted by ${by}`
        : `Moved by ${by}, ${to ? 'from' : 'to'} ${other}`;
    out.meta += dated;
  } else if (r.type === 'head') {
    out.title = s('name') ?? '';
    const c = changed.includes('choices')
      ? readers.listOf(f.choices, readers.rec, 'choices').at(-1)
      : null; // a target's answer (build.md, Targets' choices)
    const cBy = optStr(c?.by, 'by');
    const to = cBy ? `, to ${monthOf(cBy)}` : '';
    out.meta = c
      ? `${
          c.choice === 'raise'
            ? `Target raised to ${money(readers.num(c.target, 'target'), heads.get(id) ?? headWords(f))}${to}`
            : c.choice === 'more_time'
              ? `Given more time${to}`
              : c.choice === 'rest'
                ? 'Given the rest now'
                : c.choice === 'pause'
                  ? "Stopped until something's spent"
                  : 'Stopped'
        }, by ${by}`
      : r.action === 'create'
        ? `Budget head, added by ${by}. ${kindLine(heads.get(id) ?? headWords(f))}`
        : r.action === 'delete'
          ? `Budget head, deleted by ${by}${restore}`
          : r.action === 'restore'
            ? `Budget head, restored by ${by}`
            : `Budget head, changed by ${by}`;
  } else if (r.type === 'model') {
    // a draft made live (step 5; 2a, round 2)
    out.title = s('reason') ?? '';
    const month = readers.str(f.name, 'name');
    out.meta =
      `Made live by ${by}: ${n('changes')} ${n('changes') === 1 ? 'change' : 'changes'} from ${monthWord(month)}` +
      (r.open ?? [])
        .map(
          x =>
            `. ${x.name} stayed open: it had ${formatAmount(x.left, x.currency, x.minor)} on ${monthWord(month)}'s first day`
        )
        .join('');
  } else if (r.type === 'group') {
    out.title = s('name') ?? '';
    out.meta =
      r.action === 'create'
        ? `Group, added by ${by}`
        : r.action === 'delete'
          ? `Group, deleted by ${by}${restore}`
          : r.action === 'restore'
            ? `Group, restored by ${by}`
            : `Group, changed by ${by}`;
  } else if (r.type === 'debt' || r.type === 'settle') {
    // between members (step 4, part 2); a batch is one row (1a)
    const w = debtWords(r, who, by);
    out.title = w.title;
    out.meta = w.meta + dated + restore;
    out.amount = money(r.total ?? n('amount'), {
      currency: readers.str(f.currency, 'currency'),
      minor: n('minor'),
    });
    out.cls = r.action === 'delete' ? 'gone-amt' : '';
    out.note = '';
  } else if (r.type === 'over') {
    const h = heads.get(s('head') ?? '');
    out.title = headName(s('head'));
    out.meta = `Went over by ${money(n('amount'), h)}`;
  } else if (r.type === 'correction') {
    const a = accounts.get(s('account') ?? '');
    const amount = n('amount');
    out.title = name(s('account'));
    out.amount = `${amount > 0 ? '+' : '−'}${money(Math.abs(amount), a)}`;
    out.cls = r.action === 'delete' ? 'gone-amt' : amount > 0 ? 'in' : '';
    out.meta =
      (r.action === 'delete'
        ? `Correction, deleted by ${by}`
        : `Correction, by ${by}`) + dated;
  } else if (r.type === 'held') {
    // What a long-term head had in an account before ironbank (6b): never changed, only deleted and added again.
    out.title = `${name(s('account'))} holds ${money(n('amount'), heads.get(s('head') ?? ''))} for ${headName(s('head'))}`;
    out.meta = `Where it's held, ${r.action === 'delete' ? 'deleted' : 'added'} by ${by}`;
  } else if (r.type === 'leftover') {
    out.title = `${monthWord(readers.str(f.name, 'name'))}'s leftover`;
    out.meta = `In ${name(s('account'))}, by ${by}`;
  } else if (r.type === 'reconcile') {
    out.title = name(s('account'));
    out.meta = `Reconciled by ${by}: balanced on ${isoDay(readers.str(f.date, 'date'))}`;
  } else if (r.type === 'account') {
    out.title = s('name') ?? '';
    if (r.action === 'create') out.meta = `Account, added by ${by}`;
    else if (r.action === 'delete') out.meta = `Deleted by ${by}`;
    else if (changed.includes('closed'))
      out.meta = f.closed ? `Closed by ${by}` : `Reopened by ${by}`;
    else if (changed.includes('terms'))
      out.meta = termsChange(by, was.terms, f.terms, {
        currency: readers.str(f.currency, 'currency'),
        minor: n('minor'),
      });
    else out.meta = `Account changed by ${by}`;
  } else if (r.type === 'shared') {
    // A member's account Home can use: only its owner shares, stops or renames it.
    const home = wsName(app.workspace);
    const By = by === 'you' ? 'You' : by;
    out.title =
      accounts.get(id)?.name ??
      `${by === 'you' ? 'Your' : `${by}'s`} ${s('name') ?? ''}`;
    out.meta =
      r.action === 'share'
        ? `${By} let ${home} use it`
        : r.action === 'stop'
          ? `${By} stopped letting ${home} use it`
          : `Renamed by ${by}. Was ${optStr(was.name, 'name') ?? ''}`;
  } else if (r.type === 'moved') {
    // The owner's copy of a household transfer: written by their own device, so it says who recorded it there.
    const a = accounts.get(s('account') ?? '');
    const amount = n('amount');
    const where = s('where') ?? '';
    out.title = movedTitle(amount, where);
    out.amount = `${amount > 0 ? '+' : ''}${money(Math.abs(amount), a)}`;
    out.cls = r.action === 'delete' ? 'gone-amt' : amount > 0 ? 'in' : '';
    const recorder =
      f.recorded_by === meHex(app)
        ? 'you'
        : (s('recorded_by_name') ?? 'someone');
    out.meta =
      r.action === 'create'
        ? `Copied from ${where}. Recorded by ${recorder}`
        : r.action === 'delete'
          ? `Deleted in ${where}`
          : `Changed in ${where}`;
  } else if (r.type === 'workspace') {
    const home = wsName(app.workspace);
    out.title = home;
    if (
      r.action === 'update' &&
      was.name !== undefined &&
      changed.includes('name')
    )
      out.meta = `${home} renamed by ${by}: was ${readers.str(was.name, 'name')}`;
    else if (changed.includes('currency'))
      out.meta = `Main currency set to ${currencyName(readers.str(f.currency, 'currency'), true)}, by ${by}`;
    else if (changed.includes('month_day'))
      out.meta = `Month set to start on the ${ordinal(n('month_day'))}, by ${by}`;
    else if (changed.includes('days') || changed.includes('early')) {
      // version 23
      const x = dayChange(was, f) ?? "changed the month's day";
      out.meta = `${x.charAt(0).toUpperCase()}${x.slice(1)}, by ${by}`;
    } else if (changed.includes('ratio')) out.meta = `Ratio set by ${by}`;
    else if (changed.includes('expected')) {
      const currency = readers.str(f.currency, 'currency');
      const first = readers.listOf(f.expected, readers.rec, 'expected')[0];
      out.meta = `Expected income set to ${money(readers.num(first.amount, 'amount'), {currency, minor: minorUnits(currency)})} a month, by ${by}`;
    }
    // else: a household being made says nothing here, and stays out
  } else if (r.type === 'member') {
    out.title = who(r.member ?? null) === 'you' ? 'You' : who(r.member ?? null);
    const role = r.role
      ? roleLabel({preset: isPreset(r.role), name: roles[r.role] ?? r.role})
      : '';
    out.meta =
      r.action === 'join'
        ? `Joined as ${role}`
        : r.action === 'role'
          ? `Now ${role}, changed by ${by}`
          : r.action === 'leave'
            ? 'Left'
            : `Removed by ${by}`;
  }
  return out;
}

// The accounts and budget heads a row is about: what the filters match and search reads, alike (review C.2.12).
const accountsOf = (r: Row): string[] => {
  const f = r.fields ?? {};
  const imported = r.type === 'import' ? f.accounts : undefined;
  return idsIn(
    f.from,
    f.to,
    f.account,
    f.loan,
    r.type === 'account' || r.type === 'shared' ? r.id : null,
    ...(Array.isArray(imported) ? imported : [])
  );
};
const headsOf = (r: Row): string[] => {
  const f = r.fields ?? {};
  return idsIn(
    f.head,
    r.type === 'move' ? f.from : null,
    r.type === 'move' ? f.to : null,
    r.type === 'head' ? r.id : null
  );
};

// What search looks through: the row's words, its note, account and people's names, its kind, and amounts by digits.
function searchWords(
  r: Row,
  w: Words,
  accounts: Map<string, LogAccount>,
  heads: Map<string, LogHead>,
  names: Names
): string[] {
  const f = r.fields ?? {};
  const headNames = headsOf(r).map(id => heads.get(id)?.name ?? '');
  const amountTo = optNum(f.amount_to, 'amount_to');
  const ids = accountsOf(r);
  return [
    w.title,
    w.meta,
    w.note,
    ...ids.map(id => accounts.get(id)?.name ?? ''),
    ...headNames,
    names[r.by ?? '']?.name ?? '',
    names[r.member ?? '']?.name ?? '',
    r.type,
    w.amount.replace(/[^\d.]/g, ''),
    amountTo ? String(amountTo) : '',
    ...tagsOf(r),
  ].filter(Boolean);
}

// Confirming what waits (5a): as last time, at once; an EMI, or "Change first", opens its sheet filled in.
function confirmWaiting(app: App, d: WaitingDue): void {
  const kind = d.rule.kind;
  if (kind === 'emi') {
    void emiSheet(app, readers.str(d.entry.loan, 'loan'), {
      due: d.due,
      confirm: d.id,
    });
    return;
  }
  const change = () =>
    void (kind === 'spend'
      ? spendSheet(app, 'spend', undefined, {confirm: d.id, entry: d.entry})
      : entrySheet(app, kind, undefined, undefined, false, undefined, {
          id: d.id,
          entry: d.entry,
        }));
  const ok = () =>
    app.run(async () => {
      await call('confirmDue', app.current, d.id, d.entry);
      app.closeSheet();
      state(app).loaded = undefined;
      app.requestUpdate();
    });
  app.openSheet(
    () => html`<h2 class="title small">${ruleName(d.rule)}</h2>
    <p>${d.rule.currency ? formatAmount(readers.num(d.entry.amount, 'amount'), d.rule.currency, d.rule.minor ?? 0) : ''} on ${isoDay(readers.str(d.entry.date, 'date'))}, as last time.</p>${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${change}>Change first</button><button class="pill" ?disabled=${app.busy || !app.online} @click=${ok}>Confirm</button></div>`
  );
}
