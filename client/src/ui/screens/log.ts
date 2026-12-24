// The Log (build.md, Step 2): everything in a workspace, newest first, as this device holds it. A dot marks what others
// did since the Log was last shown here. Filters by kind, account, person, budget head and month, and search from one letter, in any script:
// exact matches, then word starts, then the rest, newest first in each. It all runs on the device.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, error, type Json, loadOnce, marked, sentence} from '../util.ts';
import {monthName, monthStart} from '../../months.ts';
import {loadStickers, sticker} from '../stickers.ts';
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
import {howOften, ruleName, waitingCards} from './repeat.ts';
import {viewBar, type Numbers} from '../views.ts';
import * as readers from '../../check.ts';

const PAGE = 100;
const FILTERS = ['q', 'kind', 'account', 'person', 'head', 'month', 'tag'];
const KIND_FILTERS: [key: string, label: string, types: string[]][] = [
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
    const [log, own, members, budget, imports, waiting] = await Promise.all([
      call('log', app.current, localDay()),
      call('accounts', app.current),
      call('memberAccounts', app.current),
      call('budget', app.current, localDay()),
      call('imports', app.current),
      call('waitingDues', app.current),
    ]);
    app.view.waiting = waiting;
    app.view.stickers = await loadStickers(app);
    const accounts = [
      ...own,
      ...members.map((m: Json) => ({...m, name: m.label})),
    ]; // members' accounts by what Home calls them
    Object.assign(app.view, {
      log,
      accounts,
      budget,
      imports,
      seen: app.view.seen ?? log.seen,
    });
    void call('markLogSeen', app.current, log.applied); // the dot stays for this visit, then clears
  } catch (e) {
    app.error = sentence(e);
  }
  app.requestUpdate();
}

// First entry in place of On track, the month a workspace's first spend comes (8a).
const logSticker = (app: App) => {
  const s = app.view.stickers;
  return html`${s?.firstEntry ? sticker('first_entry', `log-${app.current}`, 'coin') : s?.onTrack ? sticker('on_track', `log-${app.current}`) : nothing}${s?.backedUp ? sticker('backed_up', `log-b-${app.current}`) : nothing}`;
};

export function log(app: App): TemplateResult {
  const v = app.view;
  loadOnce(v, app, () => {
    // The filters live in the address (a wide view's cell sets a head and a month; a saved view all of them: step 6).
    const asked = new URLSearchParams(location.search);
    for (const k of FILTERS) v[k] ??= asked.get(k) ?? '';
    v.shown ??= PAGE;
    void load(app);
  });
  if (!v.log) return html`${error(app.error)}`;
  const me = meHex(app);
  const {rows, names} = v.log as {rows: Json[]; names: Json};
  const add = () => addList(app, () => startAdding(app));
  const fab = mayAdd(app)
    ? html`<button class="pill fab" @click=${add}><ib-icon name="plus"></ib-icon>${addLabel(app)}</button>`
    : nothing;
  if (!rows.length) {
    return html`<div class="empty"><ib-illustration name="safe"></ib-illustration><h1 class="title">Nothing here yet${v.stickers?.on && !v.stickers.firstEntry ? sticker('fresh_page', `log-empty-${app.current}`) : nothing}</h1>
      <p>What anyone in ${wsName(app.workspace)} adds or changes shows up here.</p>${error(app.error)}</div>${fab}`;
  }
  const accounts = new Map((v.accounts as Json[]).map(a => [a.id, a]));
  const heads = new Map(
    ((v.budget?.heads ?? []) as Json[]).map(h => [h.id, h])
  );
  const groups = (v.budget?.groups ?? []) as Json[];
  const who = (id: string) =>
    id === me ? 'you' : (names[id]?.name ?? 'someone');
  if (v.saidFor !== v.log) {
    // each row's words once per load, not on every keystroke
    v.saidFor = v.log;
    v.said = new Map(
      rows.map(r => [r, describe(r, accounts, heads, who, v.log.roles, app)])
    );
    v.searchable = new Map();
  }
  const said = v.said as Map<Json, Words>;
  const searchable = (r: Json): string[] =>
    v.searchable.get(r) ??
    v.searchable
      .set(r, searchWords(r, said.get(r)!, accounts, heads, names))
      .get(r);
  const types = KIND_FILTERS.find(k => k[0] === v.kind)![2];
  const people = [...new Set(rows.map(r => r.by))];
  const day = v.budget?.monthDay ?? null;
  if (v.monthsFor !== v.log || v.monthsDay !== day) {
    // each row's month once per load, not on every keystroke (review C.4.6)
    [v.monthsFor, v.monthsDay] = [v.log, day];
    v.rowMonth = new Map(
      rows.map(r => {
        const d = readers.opt(readers.str)((r.now ?? r.fields)?.date);
        return [
          r,
          d && day !== null ? monthName(monthStart(d, day), day) : null,
        ];
      })
    );
    v.rowMonths = [
      ...new Set(
        readers.listOf(
          [...(v.rowMonth as Map<Json, string | null>).values()].filter(
            Boolean
          ),
          readers.str
        )
      ),
    ];
  }
  const monthOfRow = (r: Json): string | null =>
    (v.rowMonth as Map<Json, string | null>).get(r) ?? null;
  const months = [
    ...new Set([
      ...readers.listOf(v.rowMonths, readers.str),
      ...(v.month ? [v.month] : []),
    ]),
  ]
    .sort()
    .reverse();
  let list = rows.filter(
    r =>
      said.get(r)!.meta &&
      (!types.length || types.includes(r.type)) &&
      (!v.account || accountsOf(r).includes(v.account)) &&
      (!v.person || r.by === v.person || r.member === v.person) &&
      (!v.head || headsOf(r).includes(v.head)) &&
      (!v.month || monthOfRow(r) === v.month) &&
      (!v.tag || tagsOf(r).includes(v.tag))
  );
  const q = String(v.q).trim();
  if (q) {
    const ranked = list
      .map(r => ({
        r,
        rank: Math.min(...searchable(r).map(w => matchRank(q, w) ?? 9)),
      }))
      .filter(x => x.rank < 9);
    list = ranked
      .sort((a, b) => a.rank - b.rank || b.r.seq - a.r.seq)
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
  const set = (k: string) => (e: Event) => {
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
  ].sort();
  let last = '';
  return html`<div class="head-row"><div><h1 class="title">Log${logSticker(app)}</h1><p class="lede">Everything in ${wsName(app.workspace)}, newest first</p></div>
      ${mayAdd(app) ? html`<button class="pill add" @click=${add}><ib-icon name="plus"></ib-icon>${addLabel(app)} <kbd>N</kbd></button>` : nothing}</div>
    <div class="findbar">
      <label class="search"><ib-icon name="search"></ib-icon><input id="log-search" type="search" aria-label="Search the Log" placeholder="Search the Log" .value=${v.q} @input=${set('q')}><kbd>/</kbd></label>
      <select class="fchip" aria-label="Kind" @change=${set('kind')}>${KIND_FILTERS.map(([key, label]) => html`<option value=${key} ?selected=${v.kind === key}>${label}</option>`)}</select>
      <select class="fchip" aria-label="Account" @change=${set('account')}><option value="">All accounts</option>${[...accounts.values()].map(a => html`<option value=${a.id} ?selected=${v.account === a.id}>${a.name}</option>`)}</select>
      <select class="fchip" aria-label="Person" @change=${set('person')}><option value="">Everyone</option>${people.filter(Boolean).map(p => html`<option value=${p} ?selected=${v.person === p}>${p === me ? 'You' : `${names[p]?.name ?? 'A member'}${names[p]?.username ? ' (username)' : ''}`}</option>`)}</select>
      ${
        groups.some(g => g.heads.length)
          ? html`<select class="fchip" aria-label="Budget head" @change=${set('head')}><option value="">All budget heads</option>${groups
              .filter(g => g.heads.length)
              .map(
                g => html`<optgroup label=${g.name}>
        ${(g.heads as Json[]).map(h => html`<option value=${h.id} ?selected=${v.head === h.id}>${h.name}</option>`)}</optgroup>`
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
                const w = said.get(r)!;
                return [
                  new Date(r.at).toISOString(),
                  readers.opt(readers.str)(r.fields?.date) ?? '',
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
    ${importNotice(app, (v.imports ?? []) as Json[])}
    ${waitingCards(app, (v.waiting ?? []) as Json[], d => confirmWaiting(app, d))}
    ${q ? html`<p class="help" role="status">${list.length ? `${list.length} found` : 'Nothing found'}</p>` : nothing}
    ${shown.map(r => {
      const label = q ? '' : dayLabel(r.at);
      const head =
        label && label !== last ? html`<p class="day">${label}</p>` : nothing;
      last = label || last;
      return html`${head}${logRow(app, r, said.get(r)!, r.seq > v.seen && r.by !== me, me, names, q)}`;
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

type Words = {
  title: string;
  meta: string;
  amount: string;
  cls: string;
  note: string;
};

function logRow(
  app: App,
  r: Json,
  w: Words,
  dot: boolean,
  me: string | null,
  names: Json,
  q: string
): TemplateResult {
  const face =
    r.type === 'over'
      ? '!'
      : r.type === 'member'
        ? (names[r.member]?.name ?? '?')
        : r.by === me
          ? 'Y'
          : (names[r.by]?.name ?? '?');
  const tagged = [r.type === 'member' ? r.member : null, r.by].some(
    id => id && id !== me && names[id]?.username
  ); // a name the server supplied
  const live =
    ['transfer', 'income', 'spend', 'refund', 'emi'].includes(r.type) &&
    r.action !== 'delete' &&
    !r.gone;
  const opened = {
    ...r.now,
    id: r.id,
    by: r.addedBy,
    at: r.addedAt,
    byName: names[r.addedBy]?.name,
    byIsUsername: names[r.addedBy]?.username,
    unsent: r.unsent && r.action === 'create',
  };
  const edit =
    live && may(app, r.type, 'update')
      ? () =>
          void (r.type === 'spend' || r.type === 'refund'
            ? spendSheet(app, r.type, opened)
            : r.type === 'emi'
              ? emiSheet(app, opened.loan, {e: opened})
              : entrySheet(app, r.type, opened))
      : r.type === 'import' &&
          r.action === 'create' &&
          may(app, 'import', 'update') &&
          importOf(app, r.id)?.undone === null &&
          !importing(importOf(app, r.id))
        ? () => void undoSheet(app, r.id, r.fields.rows)
        : r.type === 'move' && r.action === 'create' && !r.gone && !r.unsent
          ? () =>
              void moveSheet(app, {
                ...r.fields,
                id: r.id,
                by: r.by,
                at: r.at,
                byName: names[r.by]?.name,
              })
          : r.action === 'delete' && RESTORABLE.includes(r.type) && !r.unsent
            ? () => app.go(`/history/${r.type}/${r.id}`) // its history, ending in Restore
            : (r.type === 'debt' || r.type === 'settle') && !r.gone
              ? () => app.go('/books') // Between members
              : r.type === 'rule'
                ? () => app.go(`/repeating/${r.id}`)
                : null;
  const inner = html`<span class="face ${r.by === me ? 'me' : ''}">${initial(face)}</span>
    <span><span class="what">${dot ? html`<i class="nd" aria-label="New"></i>` : nothing}${marked(w.title, q)}${r.type === 'spend' && r.action === 'create' && r.id === app.view.stickers?.firstEntry ? sticker('first_entry', `entry-${r.id}`, 'coin') : nothing}</span>${tagged ? html`<span class="tag">Username</span>` : nothing}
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
const tagsOf = (r: Json): string[] =>
  readers.listOf((r.now ?? r.fields)?.tags ?? [], readers.str);

const importOf = (app: App, id: string): Json | undefined =>
  ((app.view.imports ?? []) as Json[]).find(i => i.id === id);

const money = (units: number, a: Json | undefined) =>
  a ? formatAmount(units, a.currency, a.minor) : '';

// A row's words: the entry first, then what happened to it and who did it. A rule's entry says it repeats (10a).
function describe(
  r: Json,
  accounts: Map<string, Json>,
  heads: Map<string, Json>,
  who: (id: string) => string,
  roles: Json,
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
function ruleWords(r: Json, by: string): Words {
  const x = r.repeat ?? {};
  const f = r.fields ?? {};
  const out: Words = {
    title: x.id ? ruleName(x) : 'A repeating entry',
    meta: '',
    amount: '',
    cls: '',
    note: '',
  };
  out.meta =
    r.action === 'create'
      ? `Repeating, set up by ${by}. ${x.id ? howOften(x) : ''}${f.follows ? '. Carries on an earlier rule' : ''}`
      : r.action === 'delete'
        ? `Repeating, deleted by ${by}`
        : r.action === 'restore'
          ? `Repeating, restored by ${by}`
          : r.changed.includes('failed')
            ? `Repeating stopped: it didn't post on ${isoDay(f.failed.due)}`
            : r.changed.includes('ends')
              ? `Repeating, stopped by ${by} from ${isoDay(f.ends)}`
              : r.changed.includes('once')
                ? `Repeating, a date changed by ${by}`
                : `Repeating, changed by ${by}`;
  return out;
}

function describeEntry(
  r: Json,
  accounts: Map<string, Json>,
  heads: Map<string, Json>,
  who: (id: string) => string,
  roles: Json,
  app: App
): Words {
  const f = r.fields ?? {};
  const by = who(r.by);
  const headName = (id: string) => heads.get(id)?.name ?? 'A budget head';
  const out: Words = {
    title: '',
    meta: '',
    amount: '',
    cls: '',
    note: f.note ?? '',
  };
  const dated =
    f.date && f.date !== localDay(new Date(r.at))
      ? `. Dated ${isoDay(f.date)}`
      : '';
  const name = (id: string) => accounts.get(id)?.name ?? 'An account';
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
    const imp = importOf(app, r.id);
    out.title = importTitle(r, imp);
    const undone =
      r.action === 'create' && imp?.undone !== null && imp?.undone !== undefined
        ? `. Undone, ${imp.undone} of ${r.fields.rows}`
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
    const loan = accounts.get(f.loan);
    const paid = f.head !== undefined;
    out.title = paid
      ? `EMI for ${name(f.loan)}`
      : `EMI from ${loan?.lent_to ?? name(f.loan)}`;
    out.amount = `${paid ? '' : '+'}${money(f.amount, loan)}`;
    out.cls = r.action === 'delete' ? 'gone-amt' : paid ? '' : 'in';
    out.meta =
      r.action === 'create'
        ? `EMI, added by ${by}`
        : r.action === 'delete'
          ? `EMI, deleted by ${by}`
          : r.action === 'restore'
            ? `EMI, restored by ${by}`
            : `Changed by ${by}`;
    if (r.action === 'update' && r.was.amount !== undefined)
      out.meta += `. Was ${money(r.was.amount, loan)}`;
    out.meta += `. ${paid ? 'From' : 'Into'} ${name(f.account)}${paid ? `, on ${headName(f.head)}` : ''}. Principal ${money(f.principal, loan)}, interest ${money(f.amount - f.principal, loan)}`;
    out.meta += dated + restore;
    return out;
  }
  if (r.type === 'transfer' || r.type === 'income') {
    const transfer = r.type === 'transfer';
    const from = accounts.get(transfer ? f.from : f.account);
    out.title = transfer
      ? accounts.get(f.from)?.member
        ? `From ${name(f.from)}`
        : `To ${name(f.to)}`
      : incomeKind(f.kind);
    out.amount = `${transfer ? '' : '+'}${money(f.amount, from)}`;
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
    if (r.action === 'update' && r.was.amount !== undefined)
      out.meta += `. Was ${transfer ? '' : '+'}${money(r.was.amount, from)}`;
    if (transfer && f.head) out.meta += `. For ${headName(f.head)}`; // a long-term head's money (version 10)
    out.meta += dated + restore;
  } else if (r.type === 'spend' || r.type === 'refund') {
    const spend = r.type === 'spend';
    const a = accounts.get(f.account);
    const kind = spend ? 'Spend' : 'Refund';
    out.title = headName(f.head);
    out.amount = `${spend ? '' : '+'}${money(f.amount, a)}`;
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
    if (r.action === 'update' && r.was.amount !== undefined)
      out.meta += `. Was ${spend ? '' : '+'}${money(r.was.amount, a)}`;
    out.meta += `. ${spend ? 'From' : 'Into'} ${name(f.account)}${dated}${restore}`;
  } else if (r.type === 'move') {
    const h = heads.get(f.to ?? f.from);
    out.title = f.to ? `Into ${headName(f.to)}` : `Out of ${headName(f.from)}`;
    out.amount = money(f.amount, h);
    out.cls = r.action === 'delete' ? 'gone-amt' : '';
    const other = f.to
      ? f.from
        ? headName(f.from)
        : 'Not yet given to a budget head'
      : 'Not yet given to a budget head';
    out.meta =
      r.action === 'delete'
        ? `Move, deleted by ${by}`
        : `Moved by ${by}, ${f.to ? 'from' : 'to'} ${other}`;
    out.meta += dated;
  } else if (r.type === 'head') {
    out.title = f.name;
    const c = r.changed.includes('choices')
      ? (f.choices as Json[]).at(-1)
      : null; // a target's answer (build.md, Targets' choices)
    const to = c?.by ? `, to ${monthOf(c.by)}` : '';
    out.meta = c
      ? `${
          c.choice === 'raise'
            ? `Target raised to ${money(c.target, heads.get(r.id) ?? f)}${to}`
            : c.choice === 'more_time'
              ? `Given more time${to}`
              : c.choice === 'rest'
                ? 'Given the rest now'
                : c.choice === 'pause'
                  ? "Stopped until something's spent"
                  : 'Stopped'
        }, by ${by}`
      : r.action === 'create'
        ? `Budget head, added by ${by}. ${kindLine(heads.get(r.id) ?? f)}`
        : r.action === 'delete'
          ? `Budget head, deleted by ${by}${restore}`
          : r.action === 'restore'
            ? `Budget head, restored by ${by}`
            : `Budget head, changed by ${by}`;
  } else if (r.type === 'model') {
    // a draft made live (step 5; 2a, round 2)
    out.title = f.reason;
    out.meta =
      `Made live by ${by}: ${f.changes} ${f.changes === 1 ? 'change' : 'changes'} from ${monthWord(f.name)}` +
      ((r.open ?? []) as Json[])
        .map(
          x =>
            `. ${x.name} stayed open: it had ${formatAmount(x.left, x.currency, x.minor)} on ${monthWord(f.name)}'s first day`
        )
        .join('');
  } else if (r.type === 'group') {
    out.title = f.name;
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
    const cur = {currency: f.currency, minor: f.minor};
    out.title = w.title;
    out.meta = w.meta + dated + restore;
    out.amount = money(r.total ?? f.amount, cur);
    out.cls = r.action === 'delete' ? 'gone-amt' : '';
    out.note = '';
  } else if (r.type === 'over') {
    const h = heads.get(f.head);
    out.title = headName(f.head);
    out.meta = `Went over by ${money(f.amount, h)}`;
  } else if (r.type === 'correction') {
    const a = accounts.get(f.account);
    out.title = name(f.account);
    out.amount = `${f.amount > 0 ? '+' : '−'}${money(Math.abs(f.amount), a)}`;
    out.cls = r.action === 'delete' ? 'gone-amt' : f.amount > 0 ? 'in' : '';
    out.meta =
      (r.action === 'delete'
        ? `Correction, deleted by ${by}`
        : `Correction, by ${by}`) + dated;
  } else if (r.type === 'held') {
    // What a long-term head had in an account before ironbank (6b): never changed, only deleted and added again.
    out.title = `${name(f.account)} holds ${money(f.amount, heads.get(f.head))} for ${headName(f.head)}`;
    out.meta = `Where it's held, ${r.action === 'delete' ? 'deleted' : 'added'} by ${by}`;
  } else if (r.type === 'leftover') {
    out.title = `${monthWord(f.name)}'s leftover`;
    out.meta = `In ${name(f.account)}, by ${by}`;
  } else if (r.type === 'reconcile') {
    out.title = name(f.account);
    out.meta = `Reconciled by ${by}: balanced on ${isoDay(f.date)}`;
  } else if (r.type === 'account') {
    out.title = f.name;
    if (r.action === 'create') out.meta = `Account, added by ${by}`;
    else if (r.action === 'delete') out.meta = `Deleted by ${by}`;
    else if (r.changed.includes('closed'))
      out.meta = f.closed ? `Closed by ${by}` : `Reopened by ${by}`;
    else if (r.changed.includes('terms'))
      out.meta = termsChange(by, r.was.terms, f.terms, f);
    else out.meta = `Account changed by ${by}`;
  } else if (r.type === 'shared') {
    // A member's account Home can use: only its owner shares, stops or renames it.
    const home = wsName(app.workspace);
    const By = by === 'you' ? 'You' : by;
    out.title =
      accounts.get(r.id)?.name ??
      `${by === 'you' ? 'Your' : `${by}'s`} ${f.name}`;
    out.meta =
      r.action === 'share'
        ? `${By} let ${home} use it`
        : r.action === 'stop'
          ? `${By} stopped letting ${home} use it`
          : `Renamed by ${by}. Was ${r.was.name}`;
  } else if (r.type === 'moved') {
    // The owner's copy of a household transfer: written by their own device, so it says who recorded it there.
    const a = accounts.get(f.account);
    out.title = movedTitle(f.amount, f.where);
    out.amount = `${f.amount > 0 ? '+' : ''}${money(Math.abs(f.amount), a)}`;
    out.cls = r.action === 'delete' ? 'gone-amt' : f.amount > 0 ? 'in' : '';
    const recorder =
      f.recorded_by === meHex(app) ? 'you' : (f.recorded_by_name ?? 'someone');
    out.meta =
      r.action === 'create'
        ? `Copied from ${f.where}. Recorded by ${recorder}`
        : r.action === 'delete'
          ? `Deleted in ${f.where}`
          : `Changed in ${f.where}`;
  } else if (r.type === 'workspace') {
    const home = wsName(app.workspace);
    out.title = home;
    if (
      r.action === 'update' &&
      r.was.name !== undefined &&
      r.changed.includes('name')
    )
      out.meta = `${home} renamed by ${by}: was ${r.was.name}`;
    else if (r.changed.includes('currency'))
      out.meta = `Main currency set to ${currencyName(f.currency, true)}, by ${by}`;
    else if (r.changed.includes('month_day'))
      out.meta = `Month set to start on the ${ordinal(f.month_day)}, by ${by}`;
    else if (r.changed.includes('days') || r.changed.includes('early')) {
      // version 23
      const x = dayChange(r.was, f) ?? "changed the month's day";
      out.meta = `${x.charAt(0).toUpperCase()}${x.slice(1)}, by ${by}`;
    } else if (r.changed.includes('ratio')) out.meta = `Ratio set by ${by}`;
    else if (r.changed.includes('expected'))
      out.meta = `Expected income set to ${money(f.expected[0].amount, {currency: f.currency, minor: minorUnits(f.currency)})} a month, by ${by}`;
    // else: a household being made says nothing here, and stays out
  } else if (r.type === 'member') {
    out.title = who(r.member) === 'you' ? 'You' : who(r.member);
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
const accountsOf = (r: Json): string[] => {
  const f = r.fields ?? {};
  return [
    f.from,
    f.to,
    f.account,
    f.loan,
    r.type === 'account' || r.type === 'shared' ? r.id : null,
    ...(r.type === 'import' ? (f.accounts ?? []) : []),
  ].filter(Boolean);
};
const headsOf = (r: Json): string[] => {
  const f = r.fields ?? {};
  return [
    f.head,
    r.type === 'move' ? f.from : null,
    r.type === 'move' ? f.to : null,
    r.type === 'head' ? r.id : null,
  ].filter(Boolean);
};

// What search looks through: the row's words, its note, account and people's names, its kind, and amounts by digits.
function searchWords(
  r: Json,
  w: Words,
  accounts: Map<string, Json>,
  heads: Map<string, Json>,
  names: Json
): string[] {
  const f = r.fields ?? {};
  const headNames = headsOf(r).map(id => heads.get(id)?.name ?? '');
  const ids = accountsOf(r);
  return [
    w.title,
    w.meta,
    w.note,
    ...ids.map(id => accounts.get(id)?.name ?? ''),
    ...headNames,
    names[r.by]?.name ?? '',
    names[r.member]?.name ?? '',
    r.type,
    w.amount.replace(/[^\d.]/g, ''),
    f.amount_to ? String(f.amount_to) : '',
    ...tagsOf(r),
  ].filter(Boolean);
}

// Confirming what waits (5a): as last time, at once; an EMI, or "Change first", opens its sheet filled in.
function confirmWaiting(app: App, d: Json): void {
  const kind = readers.str(d.rule.kind);
  if (kind === 'emi')
    return void emiSheet(app, d.entry.loan, {due: d.due, confirm: d.id});
  const change = () =>
    void (kind === 'spend'
      ? spendSheet(app, 'spend', undefined, {confirm: d.id, entry: d.entry})
      : entrySheet(
          app,
          kind as 'transfer' | 'income',
          undefined,
          undefined,
          false,
          undefined,
          {id: d.id, entry: d.entry}
        ));
  const ok = () =>
    app.run(async () => {
      await call('confirmDue', app.current, d.id, d.entry);
      app.closeSheet();
      app.view.loaded = null;
      app.requestUpdate();
    });
  app.openSheet(
    () => html`<h2 class="title small">${ruleName(d.rule)}</h2>
    <p>${d.rule.currency ? formatAmount(d.entry.amount, d.rule.currency, d.rule.minor) : ''} on ${isoDay(d.entry.date)}, as last time.</p>${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${change}>Change first</button><button class="pill" ?disabled=${app.busy || !app.online} @click=${ok}>Confirm</button></div>`
  );
}
