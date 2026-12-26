// The screens for the projection and the what-if (step 5, part 3).
// The projection shows the next 12 months. It shows the live budget, and next
// to a draft if there is one (14a, and 1a–4a in PR 3).
// The what-if shows scenarios. A scenario is an income and the places that it
// goes to. The screen shows up to 3 scenarios next to the budget as it is
// now (15a, and 5a–8a in PR 3).
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import type {Result} from '../../tallybound.ts';
import {call, error, screenState, sentence} from '../util.ts';
import {localDay, monthWord} from '../words.ts';
import {formatAmount, parseAmount, typedAmount} from '../../money.ts';
import {NAME_MAX, SHARES} from '../../content.ts';
import {may} from './entries.ts';
import {fromScenario} from './drafts.ts';
import * as readers from '../../check.ts';

/** The next 12 months, live and next to a draft. */
type Projection = Result<'projection'>;
/** A month of the projection. */
type PMonth = Projection['months'][number];
/** The money of a budget head at the end of each month. */
type PHead = Projection['heads'][number];
/**
 * The money that the budget gets in a month, and the money that it has left.
 */
type Sums = PMonth['live'];
/** All the scenarios, with the budget as it is now. */
type Scenarios = Result<'scenarios'>;
/** A scenario: an income and the places that it goes to. */
type Scenario = Scenarios['scenarios'][number];
/**
 * A place, as a scenario keeps it.
 *
 * The place gets an amount, a part of the income, or "the rest".
 */
type SavedPlace = {
  kind: 'head' | 'group' | 'account';
  id: string;
  amount?: number;
  part?: number;
  rest?: boolean;
};
/**
 * A row of the form for a scenario.
 *
 * It holds a place, how the place gets its money, and the text that the user
 * typed.
 */
type PlaceRow = {key: string; how: string; value: string};

/**
 * The data that the projection screen and the what-if screen keep while their
 * path is open.
 */
type State = {
  key?: string;
  projection?: Projection;
  whatif?: Scenarios;
  show?: string[];
};
const state = screenState<State>(() => ({}));

/**
 * Format an amount in a currency.
 *
 * @param units - The amount, in the minimum unit.
 * @param c - The currency and its number of decimal places.
 * @returns The amount, as text.
 */
const money = (units: number, c: {currency: string; minor: number}) =>
  formatAmount(units, c.currency, c.minor);
/**
 * Format a part of the income as a percentage.
 *
 * @param part - The part, in hundredths of a percent.
 * @returns The percentage, as text, for example "12.5%".
 */
const pct = (part: number) =>
  `${(part / 100).toLocaleString('en-GB', {maximumFractionDigits: 2})}%`;
/**
 * Show the live value with a line through it, if it is different.
 *
 * @param live - The live value, or `null` if there is no live value.
 * @param now - The value that the screen shows.
 * @returns The live value with a line through it. The value is the Lit value
 *   `nothing` if there is no live value, or if the two values are the same.
 */
const was = (live: string | null, now: string) =>
  live !== null && live !== now ? html`<s class="was">${live}</s> ` : nothing;

/**
 * Ask the engine one time for each key and refresh, then show the answer.
 *
 * If the engine gives an error, the page shows it.
 *
 * @param app - The app.
 * @param key - The data on which the answer depends.
 * @param get - The function that asks the engine.
 * @param put - The function that keeps the answer.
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
 * Read the value of the input or the select element that sent an event.
 *
 * @param target - The target of the event.
 * @returns The value.
 * @throws Malformed if the target is not a form field.
 */
const fieldValue = (target: EventTarget | null): string =>
  target instanceof HTMLSelectElement
    ? target.value
    : readers.fieldValue(target);

// --- the projection ----------------------------------------------------------------------------------------------

/**
 * Tell in words when the budget gets to a target. If it does not, tell when
 * it is short or stops, or "Not within ten years".
 *
 * @param t - The result for the target, or `undefined`.
 * @returns The words, or "" if there is no result.
 */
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

/**
 * Show the next 12 months, live or next to the draft in the path.
 *
 * @param app - The app.
 * @returns The screen.
 */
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
  /**
   * Format an amount, or give an empty text if there is no amount.
   *
   * @param n - The amount, or `null`.
   * @param h - The currency. The default is the currency of the projection.
   * @returns The amount as text, or "" if the amount is `null`.
   */
  const m = (n: number | null, h: {currency: string; minor: number} = c) =>
    n === null ? '' : money(n, h);
  /**
   * Get the money for a month that the screen shows.
   *
   * This is the money that is left. In a household, it is the money that the
   * heads get.
   *
   * @param x - The sums for the month, or `null`.
   * @returns The money, or `null` if there are no sums.
   */
  const key = (x: Sums | null) =>
    x === null ? null : p.household ? x.given : x.left;
  /**
   * Show the money for a month.
   *
   * With a draft, the cell shows the value of the draft. It also shows the live
   * value with a line through it, if the two values are different.
   *
   * @param row - The month.
   * @returns The cell.
   */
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
    <p class="lede">From ${monthWord(p.name)}${asDraft ? `, ${asDraft.live ? 'as it was' : 'live'} beside this draft` : ''}. Monthly heads spend what they get. Long-term heads save it.</p>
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
 * Tell the money of a budget head at the end of a month, or that it stopped.
 *
 * @param n - The money, or `null` after the head stops.
 * @param h - The head.
 * @returns The money as text, or "Stopped".
 */
const ends = (n: number | null, h: PHead) =>
  n === null ? 'Stopped' : money(n, h);

/**
 * Open the sheet that shows one month on a phone (4a, PR 3).
 *
 * The sheet shows the money of each head at the end of the month. With a
 * draft, it shows the live value with a line through it, next to the value of
 * the draft.
 *
 * @param app - The app.
 * @param p - The projection.
 * @param i - The index of the month.
 */
function monthSheet(app: App, p: Projection, i: number): void {
  const x = p.months[i];
  const two = !!p.draft;
  const c = {currency: p.currency ?? '', minor: p.minor};
  const d = x.draft ?? x.live; // the sums of the draft, next to live
  const shown = two ? d : x.live;
  /**
   * Get the live money of a head at the end of the month.
   *
   * @param h - The head.
   * @returns The money, or `null` if there is no value.
   */
  const live = (h: PHead) => h.live?.[i] ?? null;
  /**
   * Get the money of a head at the end of the month, as the sheet shows it.
   *
   * With a draft, this is the value of the draft. If not, it is the live value.
   *
   * @param h - The head.
   * @returns The money, or `null` if there is no value.
   */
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

/**
 * Make the key of a place.
 *
 * @param x - The place.
 * @returns The key, "kind:id".
 */
const placeKey = (x: {kind: string; id: string}) => `${x.kind}:${x.id}`;

/**
 * Show an option in the list of places for a scenario.
 *
 * @param key - The place, "kind:id".
 * @param name - The name of the place.
 * @param on - The place that the user selected.
 * @returns The option.
 */
const option = (key: string, name: string, on: string) =>
  html`<option value=${key} ?selected=${key === on}>${name}</option>`;

/**
 * Show the what-if screen: the scenarios next to the budget as it is now.
 *
 * @param app - The app.
 * @returns The screen.
 */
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
  /** A place that a scenario gives money to. */
  type Place = Scenario['places'][number];
  // All the places that the scenarios name, in the sequence in which they first
  // occur.
  const rows = new Map<string, Place>();
  for (const s of list)
    for (const x of s.places)
      if (!rows.has(placeKey(x))) rows.set(placeKey(x), x);
  /**
   * Format the money that a place gets now.
   *
   * @param x - The place.
   * @returns The amount, or "" for an account.
   */
  const now = (x: Place) =>
    x.kind === 'account'
      ? ''
      : money((x.kind === 'head' ? w.now.head : w.now.group)[x.id] ?? 0, c);
  /**
   * Tell the money that a scenario gives to a place.
   *
   * @param s - The scenario.
   * @param x - The place.
   * @returns The amount, after "The rest" or the percentage if applicable. The
   *   value is "" if the scenario does not name the place.
   */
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
  /**
   * Show the money that is left.
   *
   * @param n - The amount.
   * @returns The amount, with the `over` style if it is less than 0.
   */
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
  /**
   * Make a draft from a scenario, and open the draft.
   *
   * @param s - The scenario.
   * @returns `true` if the step worked, or `false` if not.
   */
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
      <tfoot><tr><th>Remaining</th><th></th><th>${left(nowLeft)}</th>${list.map(s => html`<th>${left(s.left)}</th>`)}</tr></tfoot></table></div>`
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

/**
 * Get the list again, and open the new scenario if the list has it.
 *
 * The app does this after it adds a scenario. The user can then change it.
 *
 * @param app - The app.
 * @param id - The identifier of the new scenario.
 */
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

/**
 * Open the sheet that changes the name, the income and the places of a
 * scenario.
 *
 * Each place gets an amount, a % of the income, or "the rest" (6a). All the
 * amounts are in the main currency (8a).
 *
 * @param app - The app.
 * @param w - All the scenarios, with the budget as it is now.
 * @param s - The scenario.
 */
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
  /**
   * Check the form and keep the scenario.
   *
   * @returns `true` if the step worked, or `false` if not.
   */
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
  /**
   * Remove the scenario.
   *
   * @returns `true` if the step worked, or `false` if not.
   */
  const del = () =>
    app.run(async () => {
      await call('deleteScenario', app.current, s.id);
      state(app).key = '';
      app.closeSheet();
    });
  /**
   * Make an event handler that puts the value of a field into a record.
   *
   * @param r - The record that keeps the value.
   * @param k - The key of the value in the record.
   * @returns The event handler.
   */
  const set =
    <K extends string>(r: Record<K, string>, k: K) =>
    (e: Event) => {
      r[k] = fieldValue(e.target);
      app.requestUpdate();
    };
  /**
   * Show the groups, the budget heads and the accounts as options.
   *
   * @param on - The place that the user selected.
   * @returns The options.
   */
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
    <p class="help">In ${w.currency ?? 'the main currency'}: a head in another currency counts at its rate. Without "the rest", the remaining amount shows at the bottom.</p>
    ${error(app.error)}
    <div class="actions"><button class="pill danger" ?disabled=${app.busy} @click=${del}>Delete</button><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
      <button class="pill" ?disabled=${app.busy} @click=${save}>Save</button></div>`
  );
}
