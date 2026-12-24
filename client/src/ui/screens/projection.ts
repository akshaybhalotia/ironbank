// The projection and what-if (step 5, part 3): twelve months ahead, live beside a draft (14a; 1a–4a, PR 3), and scenarios:
// an income and where it goes, up to three beside now (15a; 5a–8a, PR 3).
import {html, nothing, type TemplateResult} from 'lit';
import type {App} from '../app.ts';
import {call, error, type Json, sentence} from '../util.ts';
import {localDay, monthWord} from '../words.ts';
import {formatAmount, parseAmount, typedAmount} from '../../money.ts';
import {NAME_MAX, SHARES} from '../../content.ts';
import {may} from './entries.ts';
import {fromScenario} from './drafts.ts';
import * as readers from '../../check.ts';

const money = (units: number, c: Json) =>
  formatAmount(units, c.currency, c.minor);
const pct = (part: number) =>
  `${(part / 100).toLocaleString('en-GB', {maximumFractionDigits: 2})}%`;
const was = (live: string | null, now: string) =>
  live !== null && live !== now ? html`<s class="was">${live}</s> ` : nothing;

function load(
  app: App,
  key: string,
  fn: string,
  ...args: unknown[]
): Json | undefined {
  const v = app.view;
  if (v.key !== `${key}:${app.generation}`) {
    v.key = `${key}:${app.generation}`;
    void call(fn, app.current, ...args, localDay()).then(
      (x: Json) => {
        v.data = x;
        app.requestUpdate();
      },
      (e: unknown) => {
        app.error = sentence(e);
        app.requestUpdate();
      }
    );
  }
  return v.data;
}

// --- the projection ----------------------------------------------------------------------------------------------

const targetWords = (t: Json | null): string =>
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
  const p = load(app, `projection:${draft}`, 'projection', draft);
  const back = draft
    ? html`<a class="back" href="/budget/drafts/${draft}"><ib-icon name="back"></ib-icon>${p?.draft?.reason ?? 'Draft'}</a>`
    : html`<a class="back" href="/budget"><ib-icon name="back"></ib-icon>Budget</a>`;
  if (!p) return html`${back}${error(app.error)}`;
  const v = app.view;
  const show: string[] = (v.show ??= []);
  const c = {currency: p.currency, minor: p.minor};
  const two = !!p.draft;
  const heads = (p.heads as Json[]).filter(h => show.includes(h.id));
  const m = (n: number | null, h: Json = c) => (n === null ? '' : money(n, h));
  // What's left (or, in a household, what heads get) for a month: the draft's, with live struck out where they differ.
  const key = (x: Json) => (p.household ? x.given : x.left);
  const cell = (row: Json) =>
    html`${two ? was(m(key(row.live)), m(key(row.draft))) : nothing}${m(key(two ? row.draft : row.live))}`;
  const table = html`<div class="numbers lap-b"><table><thead><tr><th>Month</th><th></th>${p.household ? nothing : html`<th>Expected</th>`}
      <th>Heads get${two ? ', live' : ''}</th>${p.household ? nothing : html`<th>Left${two ? ', live' : ''}</th>`}
      ${two ? html`<th>Heads get, this draft</th>${p.household ? nothing : html`<th>Left, this draft</th>`}` : nothing}
      ${heads.map(h => html`<th>${h.name}${two ? ', live' : ''}</th>${two ? html`<th>${h.name}, this draft</th>` : nothing}`)}</tr></thead>
    <tbody>${(p.months as Json[]).map(
      (
        x,
        i
      ) => html`<tr><td>${monthWord(x.name)}</td><td></td>${p.household ? nothing : html`<td>${m(x.live.expected)}</td>`}
      <td>${m(x.live.given)}</td>${p.household ? nothing : html`<td>${m(x.live.left)}</td>`}
      ${two ? html`<td>${m(x.draft.given)}</td>${p.household ? nothing : html`<td>${m(x.draft.left)}</td>`}` : nothing}
      ${heads.map(h => html`<td>${m(h.live[i], h)}</td>${two ? html`<td>${m(h.draft?.[i] ?? null, h)}</td>` : nothing}`)}</tr>`
    )}</tbody></table></div>`;
  const list = html`<div class="ph-b"><div class="group">${(
    p.months as Json[]
  ).map(
    (
      x,
      i
    ) => html`<button class="kv draft-row" @click=${() => monthSheet(app, p, i)}>
      <span>${monthWord(x.name)}<span class="meta">${p.household ? 'Heads get' : 'Left'}</span></span><span class="amt">${cell(x)}</span></button>`
  )}</div></div>`;
  const others = (p.heads as Json[]).filter(h => !show.includes(h.id));
  return html`${back}<h1 class="title">${two ? `${p.draft.reason}: the next 12 months` : 'The next 12 months'}</h1>
    <p class="lede">From ${monthWord(p.name)}${two ? `, ${p.draft.live ? 'as it was' : 'live'} beside this draft` : ''}. Monthly heads spend what they get; long-term heads save it.</p>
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
      (p.targets as Json[]).length
        ? html`<p class="sub-h">Targets</p><div class="group">${(
            p.targets as Json[]
          ).map(
            t => html`<div class="kv"><span>${t.name}</span>
      <span class="amt">${two ? was(targetWords(t.live), targetWords(t.draft)) : nothing}${targetWords(two ? t.draft : t.live)}</span></div>`
          )}</div>`
        : nothing
    }
    ${error(app.error)}`;
}

// A month on a phone (4a, PR 3): each head's money at its end, live struck out beside the draft's.
function monthSheet(app: App, p: Json, i: number): void {
  const x = p.months[i];
  const two = !!p.draft;
  const c = {currency: p.currency, minor: p.minor};
  const at = (h: Json) => (two ? h.draft?.[i] : h.live[i]) ?? null;
  app.openSheet(
    () => html`<h2 class="title small">${monthWord(x.name)}</h2>
    <div class="group">${p.household ? nothing : html`<div class="kv"><span>Expected</span><span class="amt">${two ? was(x.live.expected === null ? null : money(x.live.expected, c), x.draft.expected === null ? '' : money(x.draft.expected, c)) : nothing}${(two ? x.draft : x.live).expected === null ? 'Not set' : money((two ? x.draft : x.live).expected, c)}</span></div>`}
      <div class="kv"><span>Heads get</span><span class="amt">${two ? was(money(x.live.given, c), money(x.draft.given, c)) : nothing}${money((two ? x.draft : x.live).given, c)}</span></div></div>
    <p class="sub-h">At its end</p>
    <div class="group">${(p.heads as Json[])
      .filter(h => h.live[i] !== null || at(h) !== null)
      .map(
        h => html`<div class="kv"><span>${h.name}</span>
      <span class="amt">${two ? was(h.live[i] === null ? 'Stopped' : money(h.live[i], h), at(h) === null ? 'Stopped' : money(at(h), h)) : nothing}${at(h) === null ? 'Stopped' : money(at(h), h)}</span></div>`
      )}</div>
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button></div>`
  );
}

// --- what-if -----------------------------------------------------------------------------------------------------

const placeKey = (x: Json) => `${x.kind}:${x.id}`;

export function whatIfScreen(app: App): TemplateResult {
  const back = html`<a class="back" href="/budget/drafts"><ib-icon name="back"></ib-icon>Drafts</a><h1 class="title">What-if</h1>`;
  if (!may(app, 'scenario'))
    return html`${back}<p class="lede">What-ifs are earners' plans for the budget.</p>`;
  const w = load(app, 'whatif', 'scenarios');
  if (!w) return html`${back}${error(app.error)}`;
  const c = {currency: w.currency, minor: w.minor};
  const list = w.scenarios as Json[];
  // Every place any scenario names, in the order they first appear.
  const rows = new Map<string, Json>();
  for (const s of list)
    for (const x of s.places as Json[])
      if (!rows.has(placeKey(x))) rows.set(placeKey(x), x);
  const now = (x: Json) =>
    x.kind === 'account'
      ? ''
      : money((x.kind === 'head' ? w.now.head : w.now.group)[x.id] ?? 0, c);
  const at = (s: Json, x: Json) => {
    const y = (s.places as Json[]).find(z => placeKey(z) === placeKey(x));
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
  const make = (s: Json) =>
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
          app.view.key = '';
          scenarioAfter(app, id);
        })}>Add a scenario</button></div>
    ${list.length >= 3 ? html`<p class="help">Three at most: delete one to add another.</p>` : nothing}${error(app.error)}`;
}

// After adding one: open it to edit, once the list has it.
function scenarioAfter(app: App, id: string): void {
  void call('scenarios', app.current, localDay()).then((w: Json) => {
    app.view.data = w;
    app.view.key = `whatif:${app.generation}`;
    const s = (w.scenarios as Json[]).find(x => x.id === id);
    if (s) scenarioSheet(app, w, s);
    app.requestUpdate();
  });
}

// A scenario's name, income and places: each an amount, a % of the income, or the rest (6a); in the main currency (8a).
function scenarioSheet(app: App, w: Json, s: Json): void {
  const c = {currency: w.currency, minor: w.minor};
  const v: Json = {
    name: s.name,
    income: typedAmount(s.income, c),
    rows: (s.places as Json[]).map(x => ({
      key: placeKey(x),
      how: x.rest ? 'rest' : x.part !== undefined ? 'part' : 'amount',
      value: x.rest
        ? ''
        : x.part !== undefined
          ? String(x.part / 100)
          : typedAmount(x.amount, c),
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
      const keys = (v.rows as Json[]).map(r => r.key);
      if (new Set(keys).size !== keys.length)
        throw new Error('Each place once');
      if ((v.rows as Json[]).filter(r => r.how === 'rest').length > 1)
        throw new Error('The rest can go to one place only');
      const places = (v.rows as Json[]).map(r => {
        const [kind, id] = r.key.split(':');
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
      app.view.key = '';
      app.closeSheet();
    });
  const del = () =>
    app.run(async () => {
      await call('deleteScenario', app.current, s.id);
      app.view.key = '';
      app.closeSheet();
    });
  const set = (r: Json, k: string) => (e: Event) => {
    r[k] = readers.elementOf(e.target, HTMLInputElement).value;
    app.requestUpdate();
  };
  const opt = (key: string, name: string, on: string) =>
    html`<option value=${key} ?selected=${key === on}>${name}</option>`;
  const options = (
    on: string
  ) => html`<optgroup label="Groups">${(w.groups as Json[]).map(g => opt(`group:${g.id}`, g.name, on))}</optgroup>
    <optgroup label="Budget heads">${(w.heads as Json[]).map(h => opt(`head:${h.id}`, h.name, on))}</optgroup>
    <optgroup label="Accounts">${(w.accounts as Json[]).map(a => opt(`account:${a.id}`, a.name, on))}</optgroup>`;
  app.openSheet(
    () => html`<h2 class="title small">${s.name}</h2>
    <div class="group"><label class="field"><span>Name</span><input maxlength=${NAME_MAX} .value=${v.name} @input=${set(v, 'name')}></label>
      <label class="field"><span>Income, a month</span><input class="amt-in" inputmode="decimal" .value=${v.income} @input=${set(v, 'income')}></label></div>
    <p class="sub-h">Where it goes</p>
    ${(v.rows as Json[]).map(
      (r, i) => html`<div class="group">
      <label class="field"><span>Place</span><select @change=${set(r, 'key')}>${options(r.key)}</select></label>
      <label class="field"><span>As</span><select @change=${set(r, 'how')}>
        <option value="amount" ?selected=${r.how === 'amount'}>An amount</option><option value="part" ?selected=${r.how === 'part'}>A % of the income</option><option value="rest" ?selected=${r.how === 'rest'}>The rest</option></select></label>
      ${r.how === 'rest' ? nothing : html`<label class="field"><span>${r.how === 'part' ? '%' : 'A month'}</span><input inputmode="decimal" .value=${r.value} @input=${set(r, 'value')}></label>`}
      <p class="row-l"><button class="link" @click=${() => {
        (v.rows as Json[]).splice(i, 1);
        app.requestUpdate();
      }}>Remove</button></p></div>`
    )}
    <p class="row-l"><button class="link" @click=${() => {
      (v.rows as Json[]).push({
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
