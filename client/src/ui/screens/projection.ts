// The projection and what-if (step 5, part 3): twelve months ahead, live beside a draft (14a; 1a–4a, PR 3), and scenarios:
// an income and where it goes, up to three beside now (15a; 5a–8a, PR 3).
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../ironbank.ts';
import {call, error, screenState, sentence} from '../util.ts';
import {localDay, monthWord} from '../words.ts';
import {formatAmount, parseAmount, typedAmount} from '../../money.ts';
import {NAME_MAX, SHARES} from '../../content.ts';
import {may} from './entries.ts';
import {fromScenario} from './drafts.ts';
import * as readers from '../../check.ts';

/** The next twelve months, live and beside a draft. */
type Projection = Result<'projection'>;
/** A month of the projection. */
type PMonth = Projection['months'][number];
/** A head's money at each month's end. */
type PHead = Projection['heads'][number];
/** What the budget gets and has left in a month. */
type Sums = PMonth['live'];
/** Every scenario, with the budget as it is now. */
type Scenarios = Result<'scenarios'>;
/** A scenario: an income and where it goes. */
type Scenario = Scenarios['scenarios'][number];
/** A place as a scenario saves it: an amount, a part of the income, or the rest. */
type SavedPlace = {
  kind: 'head' | 'group' | 'account';
  id: string;
  amount?: number;
  part?: number;
  rest?: boolean;
};
/** A row of a scenario's form: a place, how it's given, and what's typed. */
type PlaceRow = {key: string; how: string; value: string};

/** What the projection and what-if screens keep while their path is open. */
type State = {
  key?: string;
  projection?: Projection;
  whatif?: Scenarios;
  show?: string[];
};
const state = screenState<State>(() => ({}));

const money = (units: number, c: {currency: string; minor: number}) =>
  formatAmount(units, c.currency, c.minor);
const pct = (part: number) =>
  `${(part / 100).toLocaleString('en-GB', {maximumFractionDigits: 2})}%`;
const was = (live: string | null, now: string) =>
  live !== null && live !== now ? html`<s class="was">${live}</s> ` : nothing;

/**
 * Ask the engine once per key and refresh, then redraw with the answer; a failure is the page's error.
 *
 * @param app - The app.
 * @param key - What the answer depends on.
 * @param get - Asks the engine.
 * @param put - Keeps the answer.
 */
function load<T>(
  app: App,
  key: string,
  get: () => Promise<T>,
  put: (x: T) => void
): void {
  const v = state(app);
  if (v.key !== `${key}:${app.generation}`) {
    v.key = `${key}:${app.generation}`;
    void get().then(
      x => {
        put(x);
        app.requestUpdate();
      },
      (e: unknown) => {
        app.error = sentence(e);
        app.requestUpdate();
      }
    );
  }
}

/**
 * Read the value of the input or select an event came from.
 *
 * @param target - The event's target.
 * @returns Its value.
 */
const fieldValue = (target: EventTarget | null): string =>
  target instanceof HTMLSelectElement
    ? target.value
    : readers.elementOf(target, HTMLInputElement).value;

// --- the projection ----------------------------------------------------------------------------------------------

const targetWords = (
  t: Projection['targets'][number]['draft'] | undefined
): string =>
  !t
    ? ''
    : t.reached
      ? `Reached in ${monthWord(t.reached)}`
      : t.short
        ? `Short in ${monthWord(t.short)}`
        : t.stopped
          ? `Stops from ${monthWord(t.stopped)}`
          : 'Not within ten years';

export function projectionScreen(app: App): TemplateResult {
  const draft = app.path.startsWith('/budget/drafts/')
    ? app.path.split('/')[3]
    : null;
  const v = state(app);
  load(
    app,
    `projection:${draft}`,
    () => call('projection', app.current, draft, localDay()),
    x => {
      v.projection = x;
    }
  );
  const p = v.projection;
  const back = draft
    ? html`<a class="back" href="/budget/drafts/${draft}"><ib-icon name="back"></ib-icon>${p?.draft?.reason ?? 'Draft'}</a>`
    : html`<a class="back" href="/budget"><ib-icon name="back"></ib-icon>Budget</a>`;
  if (!p) return html`${back}${error(app.error)}`;
  const show: string[] = (v.show ??= []);
  const c = {currency: p.currency ?? '', minor: p.minor};
  const asDraft = p.draft;
  const two = !!asDraft;
  const heads = p.heads.filter(h => show.includes(h.id));
  const m = (n: number | null, h: {currency: string; minor: number} = c) =>
    n === null ? '' : money(n, h);
  // What's left (or, in a household, what heads get) for a month: the draft's, with live struck out where they differ.
  const key = (x: Sums | null) =>
    x === null ? null : p.household ? x.given : x.left;
  const cell = (row: PMonth) =>
    html`${two ? was(m(key(row.live)), m(key(row.draft))) : nothing}${m(key(two ? row.draft : row.live))}`;
  const table = html`<div class="numbers lap-b"><table><thead><tr><th>Month</th><th></th>${p.household ? nothing : html`<th>Expected</th>`}
      <th>Heads get${two ? ', live' : ''}</th>${p.household ? nothing : html`<th>Left${two ? ', live' : ''}</th>`}
      ${two ? html`<th>Heads get, this draft</th>${p.household ? nothing : html`<th>Left, this draft</th>`}` : nothing}
      ${heads.map(h => html`<th>${h.name}${two ? ', live' : ''}</th>${two ? html`<th>${h.name}, this draft</th>` : nothing}`)}</tr></thead>
    <tbody>${p.months.map(
      (
        x,
        i
      ) => html`<tr><td>${monthWord(x.name)}</td><td></td>${p.household ? nothing : html`<td>${m(x.live.expected)}</td>`}
      <td>${m(x.live.given)}</td>${p.household ? nothing : html`<td>${m(x.live.left)}</td>`}
      ${two ? html`<td>${m(x.draft?.given ?? null)}</td>${p.household ? nothing : html`<td>${m(x.draft?.left ?? null)}</td>`}` : nothing}
      ${heads.map(h => html`<td>${m(h.live?.[i] ?? null, h)}</td>${two ? html`<td>${m(h.draft?.[i] ?? null, h)}</td>` : nothing}`)}</tr>`
    )}</tbody></table></div>`;
  const list = html`<div class="ph-b"><div class="group">${p.months.map(
    (
      x,
      i
    ) => html`<button class="kv draft-row" @click=${() => monthSheet(app, p, i)}>
      <span>${monthWord(x.name)}<span class="meta">${p.household ? 'Heads get' : 'Left'}</span></span><span class="amt">${cell(x)}</span></button>`
  )}</div></div>`;
  const others = p.heads.filter(h => !show.includes(h.id));
  return html`${back}<h1 class="title">${asDraft ? `${asDraft.reason}: the next 12 months` : 'The next 12 months'}</h1>
    <p class="lede">From ${monthWord(p.name)}${asDraft ? `, ${asDraft.live ? 'as it was' : 'live'} beside this draft` : ''}. Monthly heads spend what they get; long-term heads save it.</p>
    <p class="row-l lap">${
      others.length
        ? html`<label class="field inline"><span>Show a head</span><select @change=${(
            e: Event
          ) => {
            const s = readers.elementOf(e.target, HTMLSelectElement);
            if (s.value) show.push(s.value);
            s.value = '';
            app.requestUpdate();
          }}>
        <option value="">Pick one</option>${others.map(h => html`<option value=${h.id}>${h.name}</option>`)}</select></label>`
        : nothing
    }
      ${heads.map(
        h =>
          html`<button class="link" @click=${() => {
            show.splice(show.indexOf(h.id), 1);
            app.requestUpdate();
          }}>Hide ${h.name}</button>`
      )}</p>
    ${table}${list}
    ${
      p.targets.length
        ? html`<p class="sub-h">Targets</p><div class="group">${p.targets.map(
            t => html`<div class="kv"><span>${t.name}</span>
      <span class="amt">${two ? was(targetWords(t.live), targetWords(t.draft)) : nothing}${targetWords(two ? t.draft : t.live)}</span></div>`
          )}</div>`
        : nothing
    }
    ${error(app.error)}`;
}

/**
 * A head's money at a month's end, or that it's stopped.
 *
 * @param n - The money, or null once it's stopped.
 * @param h - The head.
 * @returns It, in words.
 */
const ends = (n: number | null, h: PHead) =>
  n === null ? 'Stopped' : money(n, h);

// A month on a phone (4a, PR 3): each head's money at its end, live struck out beside the draft's.
function monthSheet(app: App, p: Projection, i: number): void {
  const x = p.months[i];
  const two = !!p.draft;
  const c = {currency: p.currency ?? '', minor: p.minor};
  const d = x.draft ?? x.live; // the draft's, beside live
  const shown = two ? d : x.live;
  const live = (h: PHead) => h.live?.[i] ?? null;
  const at = (h: PHead) => (two ? h.draft?.[i] : h.live?.[i]) ?? null;
  app.openSheet(
    () => html`<h2 class="title small">${monthWord(x.name)}</h2>
    <div class="group">${p.household ? nothing : html`<div class="kv"><span>Expected</span><span class="amt">${two ? was(x.live.expected === null ? null : money(x.live.expected, c), d.expected === null ? '' : money(d.expected, c)) : nothing}${shown.expected === null ? 'Not set' : money(shown.expected, c)}</span></div>`}
      <div class="kv"><span>Heads get</span><span class="amt">${two ? was(money(x.live.given, c), money(d.given, c)) : nothing}${money(shown.given, c)}</span></div></div>
    <p class="sub-h">At its end</p>
    <div class="group">${p.heads
      .filter(h => live(h) !== null || at(h) !== null)
      .map(
        h => html`<div class="kv"><span>${h.name}</span>
      <span class="amt">${two ? was(ends(live(h), h), ends(at(h), h)) : nothing}${ends(at(h), h)}</span></div>`
      )}</div>
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button></div>`
  );
}

// --- what-if -----------------------------------------------------------------------------------------------------

const placeKey = (x: {kind: string; id: string}) => `${x.kind}:${x.id}`;

/**
 * An option in a scenario's place picker.
 *
 * @param key - The place, "kind:id".
 * @param name - Its name.
 * @param on - The place picked now.
 * @returns The option.
 */
const option = (key: string, name: string, on: string) =>
  html`<option value=${key} ?selected=${key === on}>${name}</option>`;

export function whatIfScreen(app: App): TemplateResult {
  const back = html`<a class="back" href="/budget/drafts"><ib-icon name="back"></ib-icon>Drafts</a><h1 class="title">What-if</h1>`;
  if (!may(app, 'scenario'))
    return html`${back}<p class="lede">What-ifs are earners' plans for the budget.</p>`;
  const v = state(app);
  load(
    app,
    'whatif',
    () => call('scenarios', app.current, localDay()),
    x => {
      v.whatif = x;
    }
  );
  const w = v.whatif;
  if (!w) return html`${back}${error(app.error)}`;
  const c = {currency: w.currency ?? '', minor: w.minor};
  const list = w.scenarios;
  /** A place a scenario gives to. */
  type Place = Scenario['places'][number];
  // Every place any scenario names, in the order they first appear.
  const rows = new Map<string, Place>();
  for (const s of list)
    for (const x of s.places)
      if (!rows.has(placeKey(x))) rows.set(placeKey(x), x);
  const now = (x: Place) =>
    x.kind === 'account'
      ? ''
      : money((x.kind === 'head' ? w.now.head : w.now.group)[x.id] ?? 0, c);
  const at = (s: Scenario, x: Place) => {
    const y = s.places.find(z => placeKey(z) === placeKey(x));
    return !y
      ? ''
      : y.rest
        ? `The rest: ${money(y.n, c)}`
        : y.part !== undefined
          ? `${pct(y.part)}: ${money(y.n, c)}`
          : money(y.n, c);
  };
  const left = (n: number) =>
    html`<span class="amt ${n < 0 ? 'over' : ''}">${money(n, c)}</span>`;
  const nowLeft =
    w.now.income -
    [...rows.values()].reduce(
      (t, x) =>
        t +
        (x.kind === 'account'
          ? 0
          : ((x.kind === 'head' ? w.now.head : w.now.group)[x.id] ?? 0)),
      0
    );
  const make = (s: Scenario) =>
    app.run(async () => {
      const r = await call('draftFromScenario', app.current, s.id, localDay());
      Object.assign(fromScenario, {
        draft: r.draft,
        name: s.name,
        skipped: r.skipped,
      });
      app.go(`/budget/drafts/${r.draft}`);
    });
  return html`${back}<p class="lede">An income and where it goes, beside the budget as it is now. Up to three.</p>
    ${
      list.length
        ? html`<div class="numbers"><table><thead><tr><th></th><th></th><th>Now</th>${list.map(s => html`<th>${s.name} <button class="link" @click=${() => scenarioSheet(app, w, s)}>Edit</button></th>`)}</tr></thead>
      <tbody><tr><td>Income</td><td></td><td>${money(w.now.income, c)}</td>${list.map(s => html`<td>${money(s.income, c)}</td>`)}</tr>
        ${[...rows.values()].map(x => html`<tr><td>${x.name ?? 'Gone'}</td><td></td><td>${now(x)}</td>${list.map(s => html`<td>${at(s, x)}</td>`)}</tr>`)}</tbody>
      <tfoot><tr><th>What's left</th><th></th><th>${left(nowLeft)}</th>${list.map(s => html`<th>${left(s.left)}</th>`)}</tr></tfoot></table></div>`
        : html`<p class="help">No scenarios yet. Each starts as a copy of now.</p>`
    }
    <div class="actions">${list.map(s => html`<button class="pill quiet" ?disabled=${app.busy} @click=${() => make(s)}>Make a draft from ${s.name}</button>`)}
      <button class="pill" ?disabled=${app.busy || list.length >= 3} @click=${() =>
        app.run(async () => {
          const id = await call('newScenario', app.current, localDay());
          state(app).key = '';
          scenarioAfter(app, id);
        })}>Add a scenario</button></div>
    ${list.length >= 3 ? html`<p class="help">Three at most: delete one to add another.</p>` : nothing}${error(app.error)}`;
}

// After adding one: open it to edit, once the list has it.
function scenarioAfter(app: App, id: string): void {
  void call('scenarios', app.current, localDay()).then(w => {
    const v = state(app);
    v.whatif = w;
    v.key = `whatif:${app.generation}`;
    const s = w.scenarios.find(x => x.id === id);
    if (s) scenarioSheet(app, w, s);
    app.requestUpdate();
  });
}

// A scenario's name, income and places: each an amount, a % of the income, or the rest (6a); in the main currency (8a).
function scenarioSheet(app: App, w: Scenarios, s: Scenario): void {
  const c = {currency: w.currency ?? '', minor: w.minor};
  const v: {name: string; income: string; rows: PlaceRow[]} = {
    name: s.name,
    income: typedAmount(s.income, c),
    rows: s.places.map(x => ({
      key: placeKey(x),
      how: x.rest ? 'rest' : x.part !== undefined ? 'part' : 'amount',
      value: x.rest
        ? ''
        : x.part !== undefined
          ? String(x.part / 100)
          : typedAmount(x.amount ?? 0, c),
    })),
  };
  const save = () =>
    app.run(async () => {
      const income = parseAmount(v.income, c.minor);
      if (!v.name.trim()) throw new Error('Give it a name');
      if (income === null || income < 0)
        throw new Error(
          `Type the income as a number, like ${typedAmount(20000000, c)}`
        );
      const keys = v.rows.map(r => r.key);
      if (new Set(keys).size !== keys.length)
        throw new Error('Each place once');
      if (v.rows.filter(r => r.how === 'rest').length > 1)
        throw new Error('The rest can go to one place only');
      const places = v.rows.map((r): SavedPlace => {
        const [kind, id] = r.key.split(':');
        if (kind !== 'head' && kind !== 'group' && kind !== 'account')
          throw new Error('Pick a place');
        if (r.how === 'rest') return {kind, id, rest: true};
        if (r.how === 'part') {
          const part = Math.round(Number(r.value) * 100);
          if (!(part >= 1 && part <= SHARES))
            throw new Error('A percentage from 0.01 to 100');
          return {kind, id, part};
        }
        const amount = parseAmount(r.value, c.minor);
        if (amount === null || amount < 0)
          throw new Error(
            `Type each amount as a number, like ${typedAmount(1200000, c)}`
          );
        return {kind, id, amount};
      });
      await call('saveScenario', app.current, s.id, {
        name: v.name.trim(),
        income,
        places,
      });
      state(app).key = '';
      app.closeSheet();
    });
  const del = () =>
    app.run(async () => {
      await call('deleteScenario', app.current, s.id);
      state(app).key = '';
      app.closeSheet();
    });
  const set =
    <K extends string>(r: Record<K, string>, k: K) =>
    (e: Event) => {
      r[k] = fieldValue(e.target);
      app.requestUpdate();
    };
  const options = (
    on: string
  ) => html`<optgroup label="Groups">${w.groups.map(g => option(`group:${g.id}`, g.name, on))}</optgroup>
    <optgroup label="Budget heads">${w.heads.map(h => option(`head:${h.id}`, h.name, on))}</optgroup>
    <optgroup label="Accounts">${w.accounts.map(a => option(`account:${a.id}`, a.name, on))}</optgroup>`;
  app.openSheet(
    () => html`<h2 class="title small">${s.name}</h2>
    <div class="group"><label class="field"><span>Name</span><input maxlength=${NAME_MAX} .value=${v.name} @input=${set(v, 'name')}></label>
      <label class="field"><span>Income, a month</span><input class="amt-in" inputmode="decimal" .value=${v.income} @input=${set(v, 'income')}></label></div>
    <p class="sub-h">Where it goes</p>
    ${v.rows.map(
      (r, i) => html`<div class="group">
      <label class="field"><span>Place</span><select @change=${set(r, 'key')}>${options(r.key)}</select></label>
      <label class="field"><span>As</span><select @change=${set(r, 'how')}>
        <option value="amount" ?selected=${r.how === 'amount'}>An amount</option><option value="part" ?selected=${r.how === 'part'}>A % of the income</option><option value="rest" ?selected=${r.how === 'rest'}>The rest</option></select></label>
      ${r.how === 'rest' ? nothing : html`<label class="field"><span>${r.how === 'part' ? '%' : 'A month'}</span><input inputmode="decimal" .value=${r.value} @input=${set(r, 'value')}></label>`}
      <p class="row-l"><button class="link" @click=${() => {
        v.rows.splice(i, 1);
        app.requestUpdate();
      }}>Remove</button></p></div>`
    )}
    <p class="row-l"><button class="link" @click=${() => {
      v.rows.push({
        key: `group:${w.groups[0]?.id ?? ''}`,
        how: 'amount',
        value: '',
      });
      app.requestUpdate();
    }}>Add a place</button></p>
    <p class="help">In ${w.currency ?? 'the main currency'}: a head in another currency counts at its rate. Without "the rest", what's left shows at the bottom.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill danger" ?disabled=${app.busy} @click=${del}>Delete</button><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
      <button class="pill" ?disabled=${app.busy} @click=${save}>Save</button></div>`
  );
}
