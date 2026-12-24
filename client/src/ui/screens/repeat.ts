// Recurring entries (build.md, Step 4, PR 3): Repeats on Add, Repeating in More, a rule's page, and what waits for a yes.
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../ironbank.ts';
import type * as wire from '../../wire.ts';
import {call, error, loadOnce, screenState, sentence} from '../util.ts';
import {isoDay} from '../words.ts';
import {formatAmount, parseAmount, typedAmount} from '../../money.ts';
import {localDay} from '../../months.ts';
import {EMI_RULE_KEYS, EVERY_MAX} from '../../repeat.ts';
import {historyLink} from './history.ts';
import * as readers from '../../check.ts';

export type Repeat = {
  on: boolean;
  every: string;
  unit: string;
  lastDay: boolean;
  weekends: string;
  ask: boolean;
};
export const newRepeat = (): Repeat => ({
  on: false,
  every: '1',
  unit: 'm',
  lastDay: false,
  weekends: 'keep',
  ask: false,
});

/** A rule's own page. */
type RulePage = NonNullable<Result<'rulePage'>>;
/** A date coming up on a rule's page. */
type Coming = RulePage['coming'][number];
/** A rule's entry that waits for a yes, at the top of the Log. */
export type WaitingDue = Result<'waitingDues'>[number];

/** A rule, as far as how often it repeats goes. */
export type HowOftenIn = {
  kind?: string;
  every?: number | null;
  unit?: string | null;
  last_day?: boolean;
  start: string;
};
/** A rule, as far as its name goes. */
export type RuleNameIn = {
  kind: string;
  note?: string | null;
  account?: string | null;
  to?: string | null;
  loan?: string | null;
  head?: string | null;
};
/** Something with an amount in its currency, as amountOf words it. */
type Priced = {
  amount?: number | null;
  currency?: string | null;
  minor?: number | null;
};

/** The Repeating screens' own state: the list, or one rule's page. */
type State = {
  list?: Result<'repeating'>;
  r?: Result<'rulePage'>;
  loaded?: number;
};
const state = screenState<State>(() => ({}));
const optNum = readers.opt(readers.num);
const optStr = readers.opt(readers.str);

const UNIT: Record<string, [one: string, many: string]> = {
  d: ['day', 'days'],
  w: ['week', 'weeks'],
  m: ['month', 'months'],
  y: ['year', 'years'],
};
const ordinal = (n: number) =>
  `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

// "Every month on the 13th", "Every 2 weeks", "Every month on the last day": how often, in words.
export function howOften(r: HowOftenIn): string {
  if (r.kind === 'emi') return "Each EMI on the loan's schedule";
  const n = r.every ?? 1;
  const each =
    n === 1
      ? `Every ${UNIT[r.unit ?? 'm'][0]}`
      : `Every ${n} ${UNIT[r.unit ?? 'm'][1]}`;
  if (r.unit === 'm')
    return `${each} on the ${r.last_day ? 'last day' : ordinal(+r.start.slice(8, 10))}`;
  if (r.unit === 'y')
    return `${each} on ${r.last_day ? 'the last day of ' : ''}${new Date(`${r.start}T00:00:00Z`).toLocaleDateString('en-GB', {day: r.last_day ? undefined : 'numeric', month: 'long', timeZone: 'UTC'})}`;
  return each;
}

// Repeats, under When on Add (spend, income, transfer, EMI): off until set.
export function repeatRows(
  app: App,
  r: Repeat,
  date: string,
  opts: {emi?: boolean} = {}
): TemplateResult {
  const set = <K extends keyof Repeat>(k: K, v: Repeat[K]) => {
    r[k] = v;
    app.requestUpdate();
  };
  const day = +date.slice(8, 10);
  const late = r.unit === 'm' || r.unit === 'y' ? day >= 29 : false;
  const monthEnd = (() => {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.getUTCDate() === 1;
  })();
  return html`<label class="field switch"><span>Repeats</span><input type="checkbox" role="switch" aria-label="Repeats" .checked=${r.on} ?disabled=${!app.online}
      @change=${(e: Event) => set('on', readers.elementOf(e.target, HTMLInputElement).checked)}></label>
    ${
      !r.on
        ? nothing
        : opts.emi
          ? html`<p class="help">Each EMI on its day, by the loan's schedule, ending with the last one. Each waits for your yes, with its amount and split worked out then.</p>`
          : html`<div class="field"><span>Every</span><span class="every">
        <input class="num" inputmode="numeric" aria-label="How many" .value=${r.every} @input=${(e: Event) => set('every', readers.elementOf(e.target, HTMLInputElement).value)}>
        <select aria-label="Unit" @change=${(e: Event) => set('unit', readers.elementOf(e.target, HTMLSelectElement).value)}>${Object.entries(
          UNIT
        ).map(
          ([k, [one, many]]) =>
            html`<option value=${k} ?selected=${r.unit === k}>${r.every === '1' ? one : many}</option>`
        )}</select></span></div>
      ${
        (r.unit === 'm' || r.unit === 'y') && monthEnd
          ? html`<label class="field switch"><span>Always the month's last day</span><input type="checkbox" role="switch" .checked=${r.lastDay}
        @change=${(e: Event) => set('lastDay', readers.elementOf(e.target, HTMLInputElement).checked)}></label>`
          : nothing
      }
      <label class="field"><span>On a weekend</span><select @change=${(e: Event) => set('weekends', readers.elementOf(e.target, HTMLSelectElement).value)}>
        ${[
          ['keep', 'Keep the day'],
          ['before', 'The Friday before'],
          ['after', 'The Monday after'],
        ].map(
          ([k, l]) =>
            html`<option value=${k} ?selected=${r.weekends === k}>${l}</option>`
        )}</select></label>
      <label class="field switch"><span>Ask me first</span><input type="checkbox" role="switch" .checked=${r.ask} @change=${(e: Event) => set('ask', readers.elementOf(e.target, HTMLInputElement).checked)}></label>
      <p class="help">${howOften({every: +r.every || 1, unit: r.unit, last_day: r.lastDay && monthEnd, start: date})}, from ${isoDay(date)}${late && !(r.lastDay && monthEnd) ? `; in shorter months, on their last day` : ''}.
        ${r.ask ? 'Each waits at the top of the Log for a yes.' : 'Each posts by itself on its day.'}</p>`
    }`;
}

// Saves the entry as a rule's first, when Repeats is on.
export async function saveRepeating(
  app: App,
  kind: string,
  fields: wire.Fields,
  r: Repeat
): Promise<void> {
  const every = Number(r.every);
  if (
    kind !== 'emi' &&
    !(Number.isInteger(every) && every >= 1 && every <= EVERY_MAX)
  )
    throw new Error(
      `Repeat every 1 to ${EVERY_MAX} days, weeks, months or years`
    );
  const {date: _d, due: _due, ...entry} = fields;
  const monthEnd = (() => {
    const d = new Date(`${readers.str(fields.date, 'date')}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.getUTCDate() === 1;
  })();
  const keep =
    kind === 'emi'
      ? Object.fromEntries(
          Object.entries(entry).filter(([k]) => EMI_RULE_KEYS.includes(k))
        )
      : entry;
  await call('addRule', app.current, {
    kind,
    entry: keep,
    every,
    unit: r.unit,
    last_day: r.lastDay && monthEnd && (r.unit === 'm' || r.unit === 'y'),
    weekends: r.weekends,
    ask: r.ask,
    first: fields,
  });
}

/**
 * Word an amount in a rule's currency.
 *
 * @param r - The rule, for its currency.
 * @param n - The amount; the rule's own by default.
 * @returns The amount, or "" when there's no amount or currency.
 */
const amountOf = (r: Priced, n: unknown = r.amount): string =>
  typeof n === 'number' && r.currency
    ? formatAmount(n, r.currency, r.minor ?? 0)
    : '';
const KIND_WORD: Record<string, string> = {
  spend: 'Spend',
  income: 'Income',
  transfer: 'Transfer',
  emi: 'EMI',
};
export const ruleName = (r: RuleNameIn): string =>
  r.note ||
  (r.kind === 'transfer'
    ? `${r.account} to ${r.to}`
    : r.kind === 'emi'
      ? `${r.loan} EMI`
      : (r.head ?? r.account ?? KIND_WORD[r.kind]));

// Repeating, in More (round 2, 3a): every rule in the workspace you're in, with what's next.
export function repeating(app: App): TemplateResult {
  const v = state(app);
  loadOnce(
    v,
    app,
    () =>
      void call('repeating', app.current).then(
        x => {
          v.list = x;
          app.requestUpdate();
        },
        (e: unknown) => {
          app.error = sentence(e);
          app.requestUpdate();
        }
      )
  );
  const top = html`<a class="back" href="/settings"><ib-icon name="back"></ib-icon>More</a><h1 class="title">Repeating</h1>`;
  const x = v.list;
  if (!x) return html`${top}${error(app.error)}`;
  if (!x.rules.length)
    return html`${top}<p class="lede">Nothing repeats here yet.</p><p class="help">Turn on Repeats when you add a spend, income, transfer or EMI.</p>`;
  return html`${top}<div class="group">${x.rules.map(
    r => html`<a class="item" href=${`/repeating/${r.id}`}>
      <span><span class="what">${ruleName(r)}</span><span class="meta">${KIND_WORD[r.kind]} · ${howOften(r)}${r.ask ? ' · asks first' : ''}</span></span>
      <span class="amt"><span>${amountOf(r)}</span><span class="meta">${r.failed ? 'Stopped' : r.next ? `Next ${isoDay(r.next)}` : 'Stopped'}</span></span></a>`
  )}</div>`;
}

// A rule's page: what's waiting, each to change or skip; the rule changed from now on, or stopped. Entries already in the
// Log stay, and change one by one.
export function rulePage(app: App): TemplateResult {
  const id = app.path.split('/')[2];
  const v = state(app);
  loadOnce(
    v,
    app,
    () =>
      void call('rulePage', app.current, id).then(
        x => {
          v.r = x;
          app.requestUpdate();
        },
        (e: unknown) => {
          app.error = sentence(e);
          app.requestUpdate();
        }
      )
  );
  const top = html`<a class="back" href="/repeating"><ib-icon name="back"></ib-icon>Repeating</a>`;
  const r = v.r;
  if (r === undefined) return html`${top}${error(app.error)}`;
  if (r === null) return html`${top}<p class="lede">This rule isn't here.</p>`;
  const ends = r.ends;
  const stopped = !!ends && ends <= r.today;
  const why = r.failed
    ? `Stopped: it didn't post on ${isoDay(r.failed.due)} (${failWords(r.failed.code)}). Start it again to carry on.`
    : stopped && ends
      ? `Stopped from ${isoDay(ends)}.`
      : null;
  return html`${top}<h1 class="title">${ruleName(r)}</h1>
    <p class="lede">${KIND_WORD[r.kind]} of ${amountOf(r) || 'its amount on the day'}${r.account ? ` ${r.kind === 'income' ? 'into' : 'from'} ${r.account}` : ''}${r.to ? ` to ${r.to}` : ''}. ${howOften(r)}${r.weekends === 'before' ? ', the Friday before a weekend' : r.weekends === 'after' ? ', the Monday after a weekend' : ''}.
      ${r.ask ? 'Each waits for a yes.' : 'Each posts by itself.'}</p>
    ${why ? html`<p class="help">${why}</p>` : nothing}
    ${r.deleted ? html`<p class="help">This rule is deleted.${historyLink(app, 'rule', r.id)}</p>` : nothing}
    ${
      r.coming.length
        ? html`<p class="day">Coming up</p><div class="group">${r.coming.map(
            d => html`<div class="item">
        <span><span class="what">${isoDay(d.day)}</span><span class="meta">${d.state === 'skipped' ? 'Skipped' : d.state === 'waiting' ? 'Waiting for a yes' : d.once ? 'Changed for this date' : r.ask ? 'Will ask' : 'Will post'}</span></span>
        <span class="amt"><span>${d.state === 'skipped' ? '' : amountOf(r, d.entry.amount)}</span>
        ${
          r.may && d.state !== 'waiting'
            ? html`<span class="acts">${
                d.state === 'skipped' || d.once
                  ? html`<button class="link" @click=${() => void once(app, r, d.due, null)}>Put back</button>`
                  : html`${r.ask ? nothing : html`<button class="link" @click=${() => onceSheet(app, r, d)}>Change</button> `}<button class="link" @click=${() => void once(app, r, d.due, {skip: true})}>Skip</button>`
              }</span>`
            : nothing
        }</span></div>`
          )}</div>`
        : nothing
    }
    ${
      r.made.length
        ? html`<p class="day">Already in the Log</p><div class="group">${r.made.map(e => html`<div class="item"><span class="what">${isoDay(e.date)}</span><span class="amt">${amountOf(r, e.amount)}</span></div>`)}</div>
      <p class="help">These stay as they are. Change one from the Log.</p>`
        : nothing
    }
    ${error(app.error)}
    ${
      r.may
        ? html`<div class="actions">${
            stopped || r.failed
              ? html`<button class="pill" @click=${() => changeSheet(app, r, true)}>Start again</button>
        <button class="pill quiet" @click=${() => deleteRuleSheet(app, r)}>Delete rule</button>`
              : html`<button class="pill" @click=${() => changeSheet(app, r, false)}>Change from now on</button><button class="pill quiet" @click=${() => stopSheet(app, r)}>Stop</button>`
          }</div>`
        : nothing
    }
    <p class="help">Set up by ${r.by ?? 'a member'}${r.before.length ? `; it carries on a rule from ${isoDay(r.before.at(-1)?.start ?? '')}` : ''}.${r.deleted ? nothing : historyLink(app, 'rule', r.id)}</p>`;
}

const failWords = (code: string): string =>
  (
    {
      account_closed: 'its account is closed',
      no_account: 'its account is gone',
      no_head: 'its budget head is gone',
      member_account: "it can't use that member's account any more",
      not_allowed: "whoever set it up can't add these any more",
      before_start: 'its account starts later',
      not_due: "its loan's schedule changed",
    } as Record<string, string>
  )[code] ?? "it wasn't valid then";

/**
 * Read the rule's page again, after a change to it.
 *
 * @param app - The app.
 */
const reload = (app: App): void => {
  state(app).loaded = undefined;
  app.requestUpdate();
};
/**
 * Change or skip one date of a rule, or put it back.
 *
 * @param app - The app.
 * @param r - The rule.
 * @param due - The date it was due.
 * @param change - Skip it, its fields for that date, or null to put it back.
 * @returns Whether it worked.
 */
const once = (
  app: App,
  r: RulePage,
  due: string,
  change: {skip: true} | {fields: wire.Fields} | null
): Promise<boolean> =>
  app.run(async () => {
    await call('ruleOnce', app.current, r.id, due, change);
    reload(app);
  });

// This date only (4a): another amount, day or note.
function onceSheet(app: App, r: RulePage, d: Coming): void {
  const unit = {currency: r.currency ?? '', minor: r.minor ?? 0};
  const amount = optNum(d.entry.amount, 'amount');
  const v: {amount: string; date: string; note: string} = {
    amount: amount === undefined ? '' : typedAmount(amount, unit),
    date: d.day,
    note: optStr(d.entry.note, 'note') ?? '',
  };
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const n = parseAmount(v.amount, unit.minor);
      if (!n || n <= 0) throw new Error('Type the amount as a number');
      const fields: wire.Fields = {};
      if (n !== r.amount) fields.amount = n;
      if (v.date !== d.day) fields.date = v.date;
      if (v.note.trim() !== (r.note ?? '')) fields.note = v.note.trim();
      if (
        ['amount_head', 'amount_to', 'amount_main'].some(k => r.entry[k]) &&
        'amount' in fields
      )
        throw new Error(
          'This one is in two currencies: change it in the Log once it posts'
        );
      await call(
        'ruleOnce',
        app.current,
        r.id,
        d.due,
        Object.keys(fields).length ? {fields} : null
      );
      app.closeSheet();
      reload(app);
    });
  };
  const set = (k: keyof typeof v) => (e: Event) => {
    v[k] = readers.elementOf(e.target, HTMLInputElement).value;
    app.requestUpdate();
  };
  app.openSheet(
    () => html`<h2 class="title small">${isoDay(d.day)} only</h2>
    <form @submit=${save} novalidate><div class="group">
      <label class="field"><span>Amount</span><input class="amt-in" inputmode="decimal" .value=${v.amount} @input=${set('amount')}></label>
      <label class="field"><span>When</span><input type="date" .value=${v.date} @input=${set('date')}></label>
      <label class="field"><span>Note</span><input .value=${v.note} @input=${set('note')}></label></div>
      <p class="help">Only this date changes. The rule carries on as it is.</p>${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy || !app.online}>Save</button></div></form>`
  );
}

// Changed from now on (answer 1): from a date on, a new rule carries on from this one. Start again: the same, for a stopped one.
function changeSheet(app: App, r: RulePage, again: boolean): void {
  const next = r.coming.find(d => d.state === 'next')?.due ?? localDay();
  const unit = {currency: r.currency ?? '', minor: r.minor ?? 0};
  const v: {from: string; amount: string; note: string} = {
    from: again ? localDay() : next,
    amount: r.amount !== null ? typedAmount(r.amount, unit) : '',
    note: r.note ?? '',
  };
  const rep: Repeat = {
    on: true,
    every: String(r.every ?? 1),
    unit: r.unit ?? 'm',
    lastDay: r.last_day,
    weekends: r.weekends ?? 'keep',
    ask: r.ask,
  };
  const save = (ev: SubmitEvent) => {
    ev.preventDefault();
    void app.run(async () => {
      const entry: wire.Fields = {...r.entry};
      if (r.kind !== 'emi') {
        const n = parseAmount(v.amount, unit.minor);
        if (!n || n <= 0) throw new Error('Type the amount as a number');
        if (
          n !== r.amount &&
          ['amount_head', 'amount_to', 'amount_main'].some(k => entry[k])
        )
          throw new Error(
            'This one is in two currencies: stop it and add it again with both amounts'
          );
        entry.amount = n;
      }
      const note = v.note.trim();
      if (note) entry.note = note;
      else delete entry.note;
      if (v.from < localDay()) throw new Error('Pick today or a later day');
      const nid = await call('changeRule', app.current, r.id, v.from, {
        entry,
        every: Number(rep.every),
        unit: rep.unit,
        last_day: rep.lastDay,
        weekends: rep.weekends,
        ask: rep.ask,
      });
      app.closeSheet();
      app.go(`/repeating/${nid}`);
    });
  };
  const set = (k: keyof typeof v) => (e: Event) => {
    v[k] = readers.elementOf(e.target, HTMLInputElement).value;
    app.requestUpdate();
  };
  app.openSheet(
    () => html`<h2 class="title small">${again ? 'Start again' : 'Change from now on'}</h2>
    <form @submit=${save} novalidate><div class="group">
      ${r.kind === 'emi' ? nothing : html`<label class="field"><span>Amount</span><input class="amt-in" inputmode="decimal" .value=${v.amount} @input=${set('amount')}></label>`}
      <label class="field"><span>${again ? 'From' : 'First new date'}</span><input type="date" .value=${v.from} @input=${set('from')}></label>
      <label class="field"><span>Note</span><input .value=${v.note} @input=${set('note')}></label>
      ${r.kind === 'emi' ? nothing : repeatRows(app, rep, v.from)}</div>
      <p class="help">${again ? 'It carries on from this rule, so their history reads as one.' : 'Dates before it, and entries already in the Log, stay as they are.'}</p>${error(app.error)}
      <div class="actions"><button type="button" class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill" ?disabled=${app.busy || !app.online}>Save</button></div></form>`
  );
}

function stopSheet(app: App, r: RulePage): void {
  const stop = () =>
    app.run(async () => {
      await call('stopRule', app.current, r.id);
      app.closeSheet();
      reload(app);
    });
  app.openSheet(
    () => html`<h2 class="title small">Stop repeating?</h2>
    <p>Nothing more posts from today. Entries already in the Log stay. You can start it again later.</p>${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill danger" ?disabled=${app.busy || !app.online} @click=${stop}>Stop</button></div>`
  );
}

function deleteRuleSheet(app: App, r: RulePage): void {
  const remove = () =>
    app.run(async () => {
      await call('deleteRule', app.current, r.id);
      app.closeSheet();
      app.go('/repeating');
    });
  app.openSheet(
    () => html`<h2 class="title small">Delete this rule?</h2>
    <p>It leaves Repeating. Entries it made stay in the Log. Its History can bring it back.</p>${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button><button class="pill danger" ?disabled=${app.busy || !app.online} @click=${remove}>Delete</button></div>`
  );
}

// At the top of the Log (5a): a rule that asks first, on its day, with last time's amount to keep or change.
// loadAgain: has the screen showing them load again; by default, every screen's load runs again (app.generation).
export function waitingCards(
  app: App,
  list: readonly WaitingDue[],
  confirm: (d: WaitingDue) => void,
  loadAgain = (): void => {
    app.generation++;
  }
): TemplateResult {
  if (!list.length) return html``;
  const skip = (d: WaitingDue) =>
    app.run(async () => {
      await call('skipDue', app.current, d.id);
      loadAgain();
      app.requestUpdate();
    });
  return html`${list.map(
    d => html`<div class="card waiting">
    <p class="day">Waiting for you · ${isoDay(d.due)}</p>
    <p><b>${ruleName(d.rule)}</b>: ${d.rule.kind === 'emi' ? 'this EMI is due' : `${amountOf(d.rule, d.entry.amount)}, as last time`}.</p>
    ${
      d.may
        ? html`<div class="actions"><button class="pill" ?disabled=${app.busy} @click=${() => confirm(d)}>${d.rule.kind === 'emi' ? 'Record it' : 'Confirm'}</button>
      <button class="pill quiet" ?disabled=${app.busy || !app.online} @click=${() => void skip(d)}>Skip</button></div>`
        : nothing
    }</div>`
  )}`;
}
