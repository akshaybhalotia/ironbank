// Drafts (step 5, part 1): every change to the budget's money goes through one (3b). A draft shows the whole budget for
// its month, changed heads marked, with the check at the top (round 2); comparing; making it live (13a).
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../ironbank.ts';
import type * as wire from '../../wire.ts';
import {
  call,
  error,
  loadOnce,
  offline,
  screenState,
  sentence,
} from '../util.ts';
import {isoDay, localDay, monthOf, monthWord} from '../words.ts';
import {
  formatAmount,
  parseAmount,
  typedAmount,
  currencySymbol,
} from '../../money.ts';
import {NAME_MAX, NOTE_MAX, SHARES} from '../../content.ts';
import {monthEnd} from '../../months.ts';
import {may, meHex} from './entries.ts';
import * as readers from '../../check.ts';

/** A currency and its minor units: what an amount is shown in. */
type Unit = {currency: string; minor: number};
/** A draft: the whole budget for its month, as it would be made live. */
type Draft = Result<'draft'>;
/** A budget head in a draft: what's live, and what the draft plans. */
type DHead = Draft['groups'][number]['heads'][number];
/** Every draft, with who started them. */
type Drafts = Result<'drafts'>;
/** A member's part of a ratio, in hundredths of a percent. */
type Share = {member: string; part: number};

/** What the draft screens keep while their path is open. */
type State = {
  loaded?: number;
  list?: Drafts;
  budget?: Result<'budget'>;
  draftKey?: string;
  draft?: Draft;
  only?: boolean;
  opened?: string;
  against?: string | null;
};
const state = screenState<State>(() => ({}));

const optStr = readers.opt(readers.str);
const optNum = readers.opt(readers.num);
const numOrNull = readers.nullable(readers.num);

const money = (units: number, c: Unit) =>
  formatAmount(units, c.currency, c.minor);
const pct = (part: number) =>
  `${(part / 100).toLocaleString('en-GB', {maximumFractionDigits: 2})}%`;
const dayOf = (at: number | null) =>
  isoDay(localDay(at ? new Date(at) : new Date()));
const draftPath = (id: string) => `/budget/drafts/${id}`;
// A draft just made from a what-if, and what it couldn't carry (7a, PR 3): said once on the draft.
export const fromScenario: {draft: string; name: string; skipped: string[]} = {
  draft: '',
  name: '',
  skipped: [],
};

// What a draft plans for a head, in words: "₹14,000.00 a month", "₹6,00,000.00 by December 2027".
/** A head stopping: closing, or merging or splitting into others. */
type StopIn = {
  how: unknown;
  into: Array<{name: string | null; part: number}>;
};

export function planWords(
  h: Unit & {kind: string; every?: unknown},
  p: Readonly<Record<string, unknown>>,
  stop: StopIn | null = null
): string {
  if (stop) return stopWords(stop);
  if (p.paused) return 'Paused';
  const amount = optNum(p.amount, 'amount') ?? 0;
  if (h.kind === 'target') {
    const target = optNum(p.target, 'target') ?? 0;
    return p.by
      ? `${money(target, h)} by ${monthOf(readers.str(p.by, 'by'))}`
      : money(target, h);
  }
  if (h.kind === 'yearly') return `${money(amount, h)} a year`;
  if (h.kind === 'years')
    return `${money(amount, h)} every ${optNum(p.every, 'every') || optNum(h.every, 'every') || 2} years`;
  return `${money(amount, h)} a month`;
}

// A head stopping in a draft (step 5, part 2): "Merges into Groceries", "Splits into Cleaning 30%, Repairs 70%", "Closes".
export const stopWords = (s: StopIn): string =>
  s.how === 'close'
    ? 'Closes'
    : s.how === 'merge'
      ? `Merges into ${s.into[0]?.name ?? 'another head'}`
      : `Splits into ${s.into.map(x => `${x.name ?? 'a head'} ${pct(x.part)}`).join(', ')}`;
const ANSWERS: Record<string, string> = {
  pause: "Stops until something's spent",
  raise: 'Target raised',
  stop: 'Stops',
  rest: 'Gets the rest',
  more_time: 'Given more time',
};
/**
 * A target's answer, in words.
 *
 * @param a - The answer, as the draft keeps it.
 * @returns What it does, or undefined for a choice without words.
 */
const answered = (a: Readonly<Record<string, unknown>>): string | undefined =>
  ANSWERS[optStr(a.choice, 'choice') ?? ''];

// "Plan January" (11b): next month's draft if there's one, the list if there are several, or a new one.
export function planNext(
  app: App,
  b: {
    month: {nextStart: string} | null;
    drafts: Array<{id: string; month: string}>;
  },
  head?: string
): void {
  const month = b.month;
  if (!month) return;
  const mine = b.drafts.filter(d => d.month === month.nextStart);
  if (mine.length === 1)
    app.go(draftPath(mine[0].id) + (head ? `#${head}` : ''));
  else if (mine.length > 1) app.go('/budget/drafts');
  else startSheet(app, month.nextStart, head);
}

function startSheet(app: App, month: string, head?: string): void {
  const v = {reason: '', month: month.slice(0, 7)};
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      if (!v.reason.trim())
        throw new Error('Give it a reason, like Salary hike');
      const id = await call(
        'startDraft',
        app.current,
        `${v.month}-${month.slice(8, 10)}`,
        v.reason.trim(),
        localDay()
      );
      app.closeSheet();
      app.go(draftPath(id) + (head ? `#${head}` : ''));
    });
  };
  app.openSheet(
    () => html`<h2 class="title small">Plan ${monthWord(v.month)}</h2>
    <form @submit=${save} novalidate><div class="group">
      <label class="field"><span>Reason</span><input maxlength=${NAME_MAX} .value=${v.reason} placeholder="Salary hike" autofocus @input=${(
        e: Event
      ) => {
        v.reason = readers.elementOf(e.target, HTMLInputElement).value;
      }}></label>
      <label class="field"><span>From</span><input type="month" min=${month.slice(0, 7)} .value=${v.month} @input=${(
        e: Event
      ) => {
        v.month =
          readers.elementOf(e.target, HTMLInputElement).value ||
          month.slice(0, 7);
      }}></label></div>
      <p class="help">A copy of what's live then. Nothing changes until it's made live.</p>
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Start the draft</button></div>
    </form>`
  );
}

// --- the list ----------------------------------------------------------------------------------------------------

export function draftsScreen(app: App): TemplateResult {
  const v = state(app);
  loadOnce(
    v,
    app,
    () =>
      void Promise.all([
        call('drafts', app.current, localDay()),
        call('budget', app.current, localDay()),
      ]).then(
        ([d, b]) => {
          Object.assign(v, {list: d, budget: b});
          app.requestUpdate();
        },
        (e: unknown) => {
          app.error = sentence(e);
          app.requestUpdate();
        }
      )
  );
  const back = html`<a class="back" href="/budget"><ib-icon name="back"></ib-icon>Budget</a><h1 class="title">Drafts</h1>`;
  if (!may(app, 'draft'))
    return html`${back}<p class="lede">Drafts are earners' plans for the budget.</p>`;
  const all = v.list;
  if (!all) return html`${back}${error(app.error)}`;
  const who = (u: string) =>
    u === meHex(app) ? 'you' : (all.names[u]?.name ?? 'a member');
  const rows = all.drafts;
  return html`${back}
    ${
      rows.length
        ? html`<div class="list">${rows.map(
            d => html`<a class="item" href=${draftPath(d.id)}><span><span class="what">${d.reason}</span>
      <span class="meta">${
        d.live
          ? `Made live ${dayOf(d.live.at)} by ${who(d.live.by)}, from ${monthWord(d.name)}. ${d.changes} ${d.changes === 1 ? 'change' : 'changes'}`
          : `From ${monthWord(d.name)}. ${d.changes} ${d.changes === 1 ? 'change' : 'changes'}. Started by ${who(d.by)}, ${dayOf(d.at)}${d.behind ? '. Fallen behind' : ''}`
      }</span></span><span></span></a>`
          )}</div>`
        : html`<p class="lede">No drafts yet. A draft is how the budget's amounts, shares, targets and expected income change.</p>`
    }
    <p class="row-l"><button class="pill quiet" @click=${() => startSheet(app, all.next)}>New draft</button><a class="link" href="/budget/whatif">What-if</a></p>${error(app.error)}`;
}

// --- one draft ---------------------------------------------------------------------------------------------------

function loadDraft(
  app: App,
  id: string,
  against: string | null = null
): Draft | undefined {
  const v = state(app);
  if (v.draftKey !== `${id}:${against}:${app.generation}`) {
    v.draftKey = `${id}:${against}:${app.generation}`;
    void call('draft', app.current, id, against, localDay()).then(
      d => {
        v.draft = d;
        app.requestUpdate();
      },
      (e: unknown) => {
        app.error = sentence(e);
        app.requestUpdate();
      }
    );
  }
  return v.draft?.id === id ? v.draft : undefined;
}

const changedOnly = (
  app: App
) => html`<div class="seg" role="radiogroup" aria-label="Show">
    <label><input type="radio" name="show" .checked=${!state(app).only} @change=${() => {
      state(app).only = false;
      app.requestUpdate();
    }}><span>Everything</span></label>
    <label><input type="radio" name="show" .checked=${!!state(app).only} @change=${() => {
      state(app).only = true;
      app.requestUpdate();
    }}><span>Changes only</span></label></div>`;

/**
 * What's left once heads get theirs, if income is expected.
 *
 * @param e - The expected income, or null.
 * @param h - What heads get.
 * @returns What's left, or null.
 */
const left = (e: number | null, h: number) => (e === null ? null : e - h);

function check(d: Draft): TemplateResult {
  const c = {currency: d.currency ?? '', minor: d.minor};
  const x = d.check;
  const expected = x.expected && {
    live: numOrNull(x.expected.live, 'expected'),
    draft: numOrNull(x.expected.draft, 'expected'),
  };
  const cell = (what: string, live: number | null, now: number | null) =>
    html`<div>${what}<span class="amt">${live !== null && live !== now ? html`<s class="was">${money(live, c)}</s> ` : nothing}${now === null ? 'Not set' : money(now, c)}</span></div>`;
  return html`<div class="split draft-check">
    ${expected ? cell('Expected', expected.live, expected.draft) : nothing}
    ${cell('Heads get', x.heads.live, x.heads.draft)}
    ${expected ? cell('Left', left(expected.live, x.heads.live), left(expected.draft, x.heads.draft)) : nothing}</div>
    <p class="help">Each month, from ${monthWord(d.name)}.</p>`;
}

export function draftScreen(app: App): TemplateResult {
  const id = app.path.split('/')[3];
  const d = loadDraft(app, id);
  const back = html`<a class="back" href="/budget/drafts"><ib-icon name="back"></ib-icon>Drafts</a>`;
  if (!d) return html`${back}${error(app.error)}`;
  const earner = may(app, 'draft') && !d.live;
  const who = (u: string) =>
    u === meHex(app) ? 'you' : (d.names[u]?.name ?? 'a member');
  const c = {currency: d.currency ?? '', minor: d.minor};
  const v = state(app);
  const only = !!v.only;
  const open = location.hash.slice(1);
  if (open && earner && v.opened !== open) {
    v.opened = open;
    const h = d.groups.flatMap(g => g.heads).find(x => x.id === open);
    if (h) queueMicrotask(() => headSheet(app, d, h));
  }
  const row = (
    h: DHead
  ) => html`<button class="kv draft-row ${h.changed ? 'changed' : ''}" ?disabled=${!earner} @click=${() => headSheet(app, d, h)}>
      <span>${h.name}<span class="meta">${h.answer ? `${answered(h.answer) ?? 'Answered'}. ` : ''}${h.note ?? ''}</span></span>
      <span class="amt">${h.changed && planWords(h, h.live) !== planWords(h, h.draft, h.stop) ? html`<s class="was">${planWords(h, h.live)}</s> ` : nothing}${planWords(h, h.draft, h.stop)}${h.added ? html`<span class="meta">New, from ${monthWord(d.name)}</span>` : nothing}</span></button>`;
  const groups = d.groups
    .map(g => ({
      ...g,
      heads: g.heads.filter(h => !only || h.changed),
    }))
    .filter(g => g.heads.length);
  const x = d.check;
  const expected = x.expected && {
    ...x.expected,
    live: numOrNull(x.expected.live, 'expected'),
    draft: numOrNull(x.expected.draft, 'expected'),
  };
  const moved = d.moved;
  const ratio = x.ratio;
  const ratioWords = (list: Share[] | null) =>
    (list ?? [])
      .map(
        s => `${who(s.member) === 'you' ? 'You' : who(s.member)} ${pct(s.part)}`
      )
      .join(', ') || 'Not set';
  return html`${back}<h1 class="title">${d.reason}</h1>
    <p class="lede">From ${monthWord(d.name)}. ${d.live ? `Made live ${dayOf(d.live.at)} by ${who(d.live.by)}.` : `Started by ${who(d.by)}.`}
      ${earner ? html`<button class="link" @click=${() => editSheet(app, d)}>Edit</button>` : nothing}</p>
    ${
      d.behind
        ? html`<div class="notice"><i></i><p>${d.behind.reason} was made live from ${monthWord(d.behind.name)} after this draft was started. This draft's own changes stay.</p>
      ${earner ? html`<button class="link" @click=${() => app.run(() => call('bringUpToDate', app.current, d.id))}>Bring it up to date</button>` : nothing}</div>`
        : nothing
    }
    ${d.later.map(m => html`<div class="notice quiet"><i></i><p>${m.reason} is live from ${monthWord(m.name)}: from then, its amounts hold.</p></div>`)}
    ${
      moved
        ? html`<div class="notice"><i></i><p>The month's day has changed: ${monthWord(moved.name)} now starts on ${isoDay(moved.to)}. Move this draft to make it live.</p>
      ${earner ? html`<button class="link" @click=${() => app.run(() => call('editDraft', app.current, d.id, {month: moved.to}, localDay()))}>Move it to ${isoDay(moved.to)}</button>` : nothing}</div>`
        : nothing
    }
    ${d.started && !d.live ? html`<div class="notice"><i></i><p>${monthWord(d.name)} has started. Move this draft to a later month to make it live.</p></div>` : nothing}
    ${fromScenario.draft === d.id && fromScenario.skipped.length ? html`<div class="notice info"><i></i><p>Made from ${fromScenario.name}. Not carried: ${fromScenario.skipped.join(', ')}: an account isn't a budget head, and a target saves by its amount and month.</p></div>` : nothing}
    ${check(d)}
    <p class="row-l">${changedOnly(app)}<a class="link" href="${draftPath(d.id)}/projection">The next 12 months</a></p>
    ${groups.map(g => html`<section class="grp g-${g.colour ?? 'neutral'}"><h2>${g.name}</h2><div class="group">${g.heads.map(row)}</div></section>`)}
    ${
      expected && (!only || expected.changed)
        ? html`<p class="sub-h">Income</p><div class="group"><button class="kv draft-row ${expected.changed ? 'changed' : ''}" ?disabled=${!earner} @click=${() => expectedSheet(app, d, expected)}>
      <span>Expected income</span><span class="amt">${expected.changed && expected.live !== null ? html`<s class="was">${money(expected.live, c)}</s> ` : nothing}${expected.draft === null ? 'Not set' : money(expected.draft, c)}</span></button></div>`
        : nothing
    }
    ${
      ratio && (!only || ratio.changed)
        ? html`<p class="sub-h">Shared</p><div class="group"><button class="kv draft-row ${ratio.changed ? 'changed' : ''}" ?disabled=${!earner} @click=${() => ratioSheet(app, d, ratio.draft)}>
      <span>Home's ratio</span><span class="amt">${ratio.changed ? html`<s class="was">${ratioWords(ratio.live)}</s> ` : nothing}${ratioWords(ratio.draft)}</span></button></div>`
        : nothing
    }
    ${only && !d.changes ? html`<p class="help">Nothing changed yet. Tap a budget head to change it.</p>` : nothing}
    ${error(app.error)}
    <div class="actions"><a class="pill quiet" href="${draftPath(d.id)}/compare">Compare</a>${earner ? html`<button class="pill" ?disabled=${!d.changes} @click=${() => liveSheet(app, d)}>Make live</button>` : nothing}</div>
    ${earner ? html`<p class="foot-links"><button class="link danger" @click=${() => deleteSheet(app, d)}>Delete draft</button></p>` : nothing}`;
}

// A budget head in a draft: only what a draft carries (17a): its money, its own shares in Home, and a note.
function headSheet(app: App, d: Draft, h: DHead): void {
  const p = h.draft;
  const unit = (n: number | undefined) =>
    n ? formatAmount(n, h.currency, h.minor).replace(/[^\d.,]/g, '') : '';
  const v = {
    amount: unit(
      h.kind === 'target'
        ? optNum(p.target, 'target')
        : optNum(p.amount, 'amount')
    ),
    by: (optStr(p.by, 'by') ?? '').slice(0, 7),
    note: h.note ?? '',
    pcts: Object.fromEntries(
      readers
        .listOf(p.shares ?? [], readers.rec, 'shares')
        .map(s => [
          readers.str(s.member, 'member'),
          String(readers.num(s.part, 'part') / 100),
        ])
    ),
  };
  const set = (k: 'amount' | 'by' | 'note') => (e: Event) => {
    v[k] = readers.elementOf(e.target, HTMLInputElement).value;
  };
  const who = (u: string) =>
    u === meHex(app) ? 'You' : (d.names[u]?.name ?? 'A member');
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const n = parseAmount(v.amount, h.minor);
      if (n === null || n < 0)
        throw new Error(
          `Type the amount as a number, like ${typedAmount(1200000, h)}`
        );
      const plan: wire.Fields = {note: v.note.trim()};
      if (h.kind === 'target') {
        if (!/^\d{4}-\d{2}$/.test(v.by))
          throw new Error('Pick the month to reach it by');
        Object.assign(plan, {target: n, by: monthEnd(v.by)});
      } else plan.amount = n;
      if (h.own) {
        const shares = d.members.map(m => ({
          member: m,
          part: Math.round(Number(v.pcts[m] ?? 0) * 100),
        }));
        if (
          shares.some(s => !(s.part >= 0)) ||
          shares.reduce((t, s) => t + s.part, 0) !== SHARES
        )
          throw new Error('Shares need to add up to 100%');
        plan.shares = shares.filter(s => s.part > 0);
      }
      await call('planHead', app.current, d.id, h.id, plan);
      app.closeSheet();
    });
  };
  app.openSheet(
    () => html`<h2 class="title small">${h.name}</h2>
    <form @submit=${save} novalidate>
      <label class="amount-field"><span class="cur">${currencySymbol(h.currency)}</span><input class="amt-big" inputmode="decimal" aria-label=${h.kind === 'target' ? 'Target' : 'Amount'} .value=${v.amount} @input=${set('amount')} placeholder="0.00" autofocus></label>
      <p class="help">${h.kind === 'target' ? 'Target' : h.kind === 'yearly' ? 'A year' : h.kind === 'years' ? `Every ${optNum(h.draft.every, 'every') || 2} years` : 'A month'}, from ${monthWord(d.name)}. ${monthWord(d.prev)} keeps ${planWords(h, h.live)}.</p>
      <div class="group">
        ${h.kind === 'target' ? html`<label class="field"><span>By</span><input type="month" .value=${v.by} @input=${set('by')}></label>` : nothing}
        ${
          h.own
            ? d.members.map(
                m => html`<label class="field"><span>${who(m)}</span><span class="line"><input inputmode="decimal" .value=${v.pcts[m] ?? '0'}
          @input=${(e: Event) => {
            v.pcts[m] = readers.elementOf(e.target, HTMLInputElement).value;
          }}><span class="dim">%</span></span></label>`
              )
            : nothing
        }
        <label class="field"><span>Note</span><input maxlength=${NOTE_MAX} .value=${v.note} @input=${set('note')} placeholder="Why it changes"></label></div>
      ${h.answer ? html`<p class="help">${answered(h.answer) ?? 'Answered'}, from ${monthWord(d.name)}: its target's answer.</p>` : nothing}
      <p class="help">Its name and group change on its own page, at once.</p>
      ${
        h.stop
          ? nothing
          : html`<div class="list kinds">
        ${pick('swap', 'Merge into…', 'Another head takes over', () => mergeSheet(app, d, h))}
        ${pick('plus', 'Split…', 'New heads take over', () => splitSheet(app, d, h))}
        ${
          h.draft.paused
            ? pick(
                'star',
                'Resume',
                `Paused since ${monthWord(h.pausedFrom ?? d.name)}`,
                () => resumeSheet(app, d, h)
              )
            : pick('star', 'Pause', 'Nothing new until resumed', () =>
                app.run(async () => {
                  await call('planHead', app.current, d.id, h.id, {
                    paused: true,
                  });
                  app.closeSheet();
                })
              )
        }
        ${pick('lock', 'Close', 'Stops for good, once at zero', () => closeSheet(app, d, h))}</div>`
      }
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
        ${
          h.changed && !h.answer
            ? html`<button type="button" class="pill quiet" @click=${() =>
                app.run(async () => {
                  await call('unplanHead', app.current, d.id, h.id);
                  app.closeSheet();
                })}>As live</button>`
            : nothing
        }
        <button class="pill" ?disabled=${app.busy}>Done</button></div>
    </form>`
  );
}

function expectedSheet(
  app: App,
  d: Draft,
  expected: {live: number | null; draft: number | null}
): void {
  const c = {currency: d.currency ?? '', minor: d.minor};
  const v = {
    amount: expected.draft
      ? formatAmount(expected.draft, c.currency, c.minor).replace(
          /[^\d.,]/g,
          ''
        )
      : '',
  };
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const n = parseAmount(v.amount, c.minor);
      if (!n || n <= 0)
        throw new Error(
          `Type the amount as a number, like ${typedAmount(12000000, c)}`
        );
      await call(
        'editDraft',
        app.current,
        d.id,
        {expected: n === expected.live ? 0 : n},
        localDay()
      );
      app.closeSheet();
    });
  };
  app.openSheet(
    () => html`<h2 class="title small">Expected income</h2>
    <form @submit=${save} novalidate>
      <label class="amount-field"><span class="cur">${currencySymbol(c.currency)}</span><input class="amt-big" inputmode="decimal" aria-label="Expected income" .value=${v.amount} @input=${(
        e: Event
      ) => {
        v.amount = readers.elementOf(e.target, HTMLInputElement).value;
      }} placeholder="0.00" autofocus></label>
      <p class="help">Each month, from ${monthWord(d.name)}.</p>${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Done</button></div>
    </form>`
  );
}

function ratioSheet(app: App, d: Draft, draft: Share[] | null): void {
  const now = draft ?? [];
  const v = {
    pcts: Object.fromEntries(
      d.members.map(m => [
        m,
        String((now.find(s => s.member === m)?.part ?? 0) / 100),
      ])
    ),
  };
  const who = (u: string) =>
    u === meHex(app) ? 'You' : (d.names[u]?.name ?? 'A member');
  const save = () =>
    app.run(async () => {
      const shares = d.members
        .map(m => ({
          member: m,
          part: Math.round(Number(v.pcts[m] ?? 0) * 100),
        }))
        .filter(s => s.part > 0);
      if (
        shares.some(s => !(s.part > 0)) ||
        shares.reduce((t, s) => t + s.part, 0) !== SHARES
      )
        throw new Error('Shares need to add up to 100%');
      await call('editDraft', app.current, d.id, {ratio: shares}, localDay());
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">Home's ratio</h2>
    <div class="group">${d.members.map(
      m => html`<label class="field"><span>${who(m)}</span><span class="line"><input inputmode="decimal" .value=${v.pcts[m]}
      @input=${(e: Event) => {
        v.pcts[m] = readers.elementOf(e.target, HTMLInputElement).value;
      }}><span class="dim">%</span></span></label>`
    )}</div>
    <p class="help">Adds up to 100%. From ${monthWord(d.name)}.</p>${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy} @click=${save}>Done</button></div>`
  );
}

function editSheet(app: App, d: Draft): void {
  const v = {
    reason: d.reason,
    month: d.month.slice(0, 7),
  };
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      if (!v.reason.trim()) throw new Error('Give it a reason');
      await call(
        'editDraft',
        app.current,
        d.id,
        {
          reason: v.reason.trim(),
          ...(v.month !== d.month.slice(0, 7)
            ? {month: `${v.month}-${d.month.slice(8, 10)}`}
            : {}),
        },
        localDay()
      );
      app.closeSheet();
    });
  };
  app.openSheet(
    () => html`<h2 class="title small">Edit draft</h2>
    <form @submit=${save} novalidate><div class="group">
      <label class="field"><span>Reason</span><input maxlength=${NAME_MAX} .value=${v.reason} @input=${(
        e: Event
      ) => {
        v.reason = readers.elementOf(e.target, HTMLInputElement).value;
      }}></label>
      <label class="field"><span>From</span><input type="month" .value=${v.month} @input=${(
        e: Event
      ) => {
        v.month =
          readers.elementOf(e.target, HTMLInputElement).value || v.month;
      }}></label></div>
      ${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy}>Save</button></div>
    </form>`
  );
}

function deleteSheet(app: App, d: Draft): void {
  app.openSheet(
    () => html`<h2 class="title small">Delete ${d.reason}?</h2><p>Its changes go with it. What's live stays as it is.</p>${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
      <button class="pill danger" ?disabled=${app.busy} @click=${() =>
        app.run(async () => {
          await call('deleteDraft', app.current, d.id);
          app.closeSheet();
          app.go('/budget/drafts');
        })}>Delete draft</button></div>`
  );
}

// The confirm (13a): what changes, from when; an earner, online.
function liveSheet(app: App, d: Draft): void {
  const c = {currency: d.currency ?? '', minor: d.minor};
  const heads = d.groups.flatMap(g => g.heads).filter(h => h.changed);
  const x = d.check;
  const expected = x.expected && {
    changed: x.expected.changed,
    live: numOrNull(x.expected.live, 'expected'),
    draft: numOrNull(x.expected.draft, 'expected'),
  };
  app.openSheet(
    () => html`<h2 class="title small">Make ${d.reason} live?</h2>
    <div class="group">${heads.map(h => html`<div class="kv"><span>${h.name}</span><span class="amt">${planWords(h, h.live) !== planWords(h, h.draft) ? html`<s class="was">${planWords(h, h.live)}</s> ` : nothing}${h.answer ? answered(h.answer) : planWords(h, h.draft, h.stop)}</span></div>`)}
      ${expected?.changed ? html`<div class="kv"><span>Expected income</span><span class="amt">${expected.live !== null ? html`<s class="was">${money(expected.live, c)}</s> ` : nothing}${money(expected.draft ?? 0, c)}</span></div>` : nothing}
      ${x.ratio?.changed ? html`<div class="kv"><span>Home's ratio</span><span class="amt">Changed</span></div>` : nothing}</div>
    <p class="small-note">From the start of ${monthWord(d.name)}. ${monthWord(d.prev)} stays as it is.${d.household ? ' Everyone sees it in the Log; the other earners are told.' : ''}</p>
    ${offline(app, 'Making it live needs')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          await call('makeLive', app.current, d.id, localDay());
          app.closeSheet();
        })}>Make live</button></div>`
  );
}

/**
 * How much more a head gets a month in the draft.
 *
 * @param h - The head.
 * @returns The draft's amount a month less live's.
 */
const diff = (h: DHead) => h.perMonth.draft - h.perMonth.live;

// --- comparing (12a; 5a in round 2) ----------------------------------------------------------------------------------

export function compareScreen(app: App): TemplateResult {
  const id = app.path.split('/')[3];
  const v = state(app);
  loadOnce(
    v,
    app,
    () =>
      void call('drafts', app.current, localDay()).then(
        l => {
          v.list = l;
          app.requestUpdate();
        },
        () => {}
      )
  );
  const d = loadDraft(app, id, v.against ?? null);
  const back = html`<a class="back" href=${draftPath(id)}><ib-icon name="back"></ib-icon>${d?.reason ?? 'Draft'}</a>`;
  if (!d) return html`${back}${error(app.error)}`;
  const c = {currency: d.currency ?? '', minor: d.minor};
  const only = !!v.only;
  const others = (v.list?.drafts ?? []).filter(x => x.id !== id && !x.live);
  const vs = d.against ? d.against.reason : 'live';
  const sign = (n: number, cur: Unit) =>
    n ? `${n > 0 ? '+' : '−'}${money(Math.abs(n), cur)}` : '';
  const groups = d.groups
    .map(g => ({
      ...g,
      heads: g.heads.filter(h => !only || h.changed),
    }))
    .filter(g => g.heads.length);
  const x = d.check;
  const table = html`<div class="numbers lap-b"><table><thead><tr><th>Budget head</th><th></th><th>${d.against ? d.against.reason : 'Live'}</th><th>This draft</th><th>A month</th></tr></thead>
    <tbody>${groups.map(
      g =>
        html`<tr><td colspan="5"><b>${g.name}</b></td></tr>${g.heads.map(
          h => html`<tr><td>${h.name}${h.changed ? ' ✱' : ''}</td><td></td>
      <td>${planWords(h, h.live)}</td><td>${planWords(h, h.draft, h.stop)}</td><td>${sign(diff(h), h)}</td></tr>`
        )}`
    )}</tbody>
    <tfoot><tr><th>What budget heads get</th><th></th><th>${money(x.heads.live, c)}</th><th>${money(x.heads.draft, c)}</th><th>${sign(x.heads.draft - x.heads.live, c)}</th></tr></tfoot></table></div>`;
  const list = html`<div class="ph-b">${groups.map(
    g =>
      html`<section class="grp g-${g.colour ?? 'neutral'}"><h2>${g.name}</h2><div class="group">${g.heads.map(
        h => html`<div class="kv ${h.changed ? 'changed' : ''}">
      <span>${h.name}${diff(h) ? html`<span class="meta">${sign(diff(h), h)} a month</span>` : nothing}</span>
      <span class="amt">${h.changed && planWords(h, h.live) !== planWords(h, h.draft, h.stop) ? html`<s class="was">${planWords(h, h.live)}</s> ` : nothing}${planWords(h, h.draft, h.stop)}</span></div>`
      )}</div></section>`
  )}</div>`;
  return html`${back}<h1 class="title">${d.reason}, compared with ${vs}</h1><p class="lede">From ${monthWord(d.name)}.</p>
    ${check(d)}
    <p class="row-l">${changedOnly(app)}
      ${
        others.length
          ? html`<label class="field inline"><span>Compare with</span><select @change=${(
              e: Event
            ) => {
              v.against =
                readers.elementOf(e.target, HTMLSelectElement).value || null;
              app.requestUpdate();
            }}>
        <option value="" ?selected=${!v.against}>What's live</option>${others.map(o => html`<option value=${o.id} ?selected=${v.against === o.id}>${o.reason}</option>`)}</select></label>`
          : nothing
      }</p>
    ${table}${list}${error(app.error)}`;
}

// --- merging, splitting, pausing and closing (step 5, part 2) ---------------------------------------------------------

const pick = (
  icon: string,
  what: string,
  meta: string,
  go: () => void
) => html`<button type="button" class="item" @click=${go}><span class="ico neutral"><ib-icon name=${icon}></ib-icon></span>
    <span><span class="what">${what}</span><span class="meta">${meta}</span></span><span></span></button>`;
const others = (d: Draft, h: DHead): DHead[] =>
  d.groups
    .flatMap(g => g.heads)
    .filter(x => x.id !== h.id && !x.stop && x.currency === h.currency);
const leftNow = (h: DHead) =>
  `${h.name} has ${money(Math.abs(h.balance), h)} ${h.balance < 0 ? 'over' : 'left'} now`;

// What it has left, or owes, at its last month's end moves into the head that stays (5a; 1a in PR 2), which keeps its shares (6a).
function mergeSheet(app: App, d: Draft, h: DHead): void {
  const list = others(d, h);
  const v = {into: list[0]?.id ?? ''};
  const save = () =>
    app.run(async () => {
      if (!v.into) throw new Error('Pick the head that takes over');
      await call('planHead', app.current, d.id, h.id, {
        stop: {how: 'merge', into: [{head: v.into, part: SHARES}]},
      });
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">Merge ${h.name}</h2>
    <div class="group"><label class="field"><span>Into</span><select @change=${(
      e: Event
    ) => {
      v.into = readers.elementOf(e.target, HTMLSelectElement).value;
      app.requestUpdate();
    }}>
      ${list.map(x => html`<option value=${x.id} ?selected=${v.into === x.id}>${x.name}</option>`)}</select></label></div>
    <p class="help">${leftNow(h)}. What it has at the end of ${monthWord(d.prev)} moves into ${list.find(x => x.id === v.into)?.name ?? 'it'} in ${monthWord(d.name)}, and ${h.name} stops. Spends dated later count there.${d.household ? ' The head that stays keeps its own shares.' : ''}</p>
    ${list.length ? nothing : html`<p class="help">No other head in ${h.currency} to merge into.</p>`}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy || !list.length} @click=${save}>Add to draft</button></div>`
  );
}

/**
 * Keep what's typed into a split row's field.
 *
 * @param r - The row.
 * @param k - The field.
 * @returns The input handler.
 */
const setRow =
  <K extends string>(r: Record<K, string>, k: K) =>
  (e: Event) => {
    r[k] = readers.elementOf(e.target, HTMLInputElement).value;
  };

// New heads take over, each with an amount a month; what's left goes all to one, or by % (6a; 2a in PR 2).
function splitSheet(app: App, d: Draft, h: DHead): void {
  const v: {
    rows: Array<{name: string; amount: string; pct: string}>;
    all: boolean;
  } = {
    rows: [
      {name: '', amount: '', pct: '50'},
      {name: '', amount: '', pct: '50'},
    ],
    all: false,
  };
  const save = () =>
    app.run(async () => {
      const parts = v.rows.map((r, i) => ({
        name: r.name.trim(),
        amount: parseAmount(r.amount, h.minor),
        part: v.all ? (i === 0 ? SHARES : 0) : Math.round(Number(r.pct) * 100),
      }));
      if (parts.some(p => !p.name))
        throw new Error('Give each new head a name');
      if (parts.some(p => !p.amount || p.amount <= 0))
        throw new Error(
          `Type each amount as a number, like ${typedAmount(300000, h)}`
        );
      if (
        !v.all &&
        (parts.some(p => !(p.part > 0)) ||
          parts.reduce((t, p) => t + p.part, 0) !== SHARES)
      )
        throw new Error('The parts need to add up to 100%');
      await call(
        'splitHead',
        app.current,
        d.id,
        h.id,
        parts.map(p => ({name: p.name, amount: p.amount!, part: p.part}))
      );
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">Split ${h.name}</h2>
    ${v.rows.map(
      (r, i) => html`<div class="group">
      <label class="field"><span>New head ${i + 1}</span><input maxlength=${NAME_MAX} .value=${r.name} @input=${setRow(r, 'name')} placeholder=${i ? 'Repairs' : 'Cleaning'}></label>
      <label class="field"><span>A month</span><input class="amt-in" inputmode="decimal" .value=${r.amount} @input=${setRow(r, 'amount')} placeholder="0.00"></label>
      ${v.all ? nothing : html`<label class="field"><span>Of what's left</span><span class="line"><input inputmode="decimal" .value=${r.pct} @input=${setRow(r, 'pct')}><span class="dim">%</span></span></label>`}</div>`
    )}
    <p class="row-l"><button class="link" @click=${() => {
      v.rows.push({name: '', amount: '', pct: '0'});
      app.requestUpdate();
    }}>Add another</button></p>
    <div class="seg" role="radiogroup" aria-label="What's left">
      <label><input type="radio" name="split-left" .checked=${v.all} @change=${() => {
        v.all = true;
        app.requestUpdate();
      }}><span>All to the first</span></label>
      <label><input type="radio" name="split-left" .checked=${!v.all} @change=${() => {
        v.all = false;
        app.requestUpdate();
      }}><span>By %</span></label></div>
    <p class="help">${leftNow(h)}. What it has at the end of ${monthWord(d.prev)} divides between them in ${monthWord(d.name)}; spends dated later count in the first. The new heads are added now, starting in ${monthWord(d.name)}.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy} @click=${save}>Add to draft</button></div>`
  );
}

// Resuming a paused target: keep its month, or move it later by the months it was paused (4, PR 2).
function resumeSheet(app: App, d: Draft, h: DHead): void {
  const resume = (by?: string) =>
    app.run(async () => {
      await call('planHead', app.current, d.id, h.id, {
        paused: false,
        ...(by ? {by} : {}),
      });
      app.closeSheet();
    });
  const by = optStr(h.draft.by, 'by');
  const from = h.pausedFrom;
  if (h.kind !== 'target' || !by || !from) {
    void resume();
    return;
  }
  const n = monthsBetween(from, d.name);
  const later = monthEnd(addMonthsYm(by.slice(0, 7), n));
  app.openSheet(
    () => html`<h2 class="title small">Resume ${h.name}</h2>
    <p>Paused since ${monthWord(from)}: ${n} ${n === 1 ? 'month' : 'months'}.</p>
    <div class="list kinds">${pick('tick', `Keep ${monthOf(by)}`, "What's still to save spreads over the months left", () => void resume())}
      ${pick('plus', `Move it to ${monthOf(later)}`, `Later by the ${n === 1 ? 'month' : 'months'} it was paused`, () => void resume(later))}</div>
    ${error(app.error)}<div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button></div>`
  );
}

// Closing needs it at zero first (8b): checked when the draft is made live, and again on its month's first day (5, PR 2).
function closeSheet(app: App, d: Draft, h: DHead): void {
  const save = () =>
    app.run(async () => {
      await call('planHead', app.current, d.id, h.id, {stop: {how: 'close'}});
      app.closeSheet();
    });
  app.openSheet(
    () => html`<h2 class="title small">Close ${h.name}</h2>
    ${
      h.balance !== 0
        ? html`<div class="notice"><i></i><p>${leftNow(h)}. Move it to another head first: the draft can't be made live until it's at zero.</p>
      <a class="link" href="/budget/${h.id}">Move money</a></div>`
        : nothing
    }
    <p class="help">It stops for good from ${monthWord(d.name)}; its page keeps its past. If it isn't at zero on ${monthWord(d.name)}'s first day, it stays open and the Log says so.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy} @click=${save}>Add to draft</button></div>`
  );
}

const monthsBetween = (a: string, b: string) =>
  (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
const addMonthsYm = (ym: string, n: number) => {
  const t = +ym.slice(0, 4) * 12 + +ym.slice(5, 7) - 1 + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};
