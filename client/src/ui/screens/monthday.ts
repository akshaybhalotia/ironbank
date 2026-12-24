// The Budget's menu and the month's day (step 5, part 4): the day from a month on, or the last working day (16a); starting
// next month early, and undoing it the same day (4b, PR 4). Everything else the menu holds opens its own screen (3a).
import {html, nothing} from 'lit';
import type {App} from '../app.ts';
import {call, error, offline} from '../util.ts';
import {isoDay, localDay, monthWord} from '../words.ts';
import {
  addMonths,
  namedStart,
  plannedStart,
  scheduleProblem,
  type Day,
  type Schedule,
} from '../../months.ts';
import {may} from './entries.ts';
import {ordinal, type Budget} from './budget.ts';
import * as readers from '../../check.ts';

const optNum = readers.opt(readers.num);

const item = (
  what: string,
  meta: string,
  go: () => void,
  off = false
) => html`<button type="button" class="item" ?disabled=${off} @click=${go}>
    <span><span class="what">${what}</span>${meta ? html`<span class="meta">${meta}</span>` : nothing}</span><span></span></button>`;
/** The budget's month's day, as the menu words it: a day, or the last working day. */
type Setting = {rule?: string; day?: unknown};
/** The budget, with the month it's in. */
type InMonth = Budget & {month: NonNullable<Budget['month']>};
/** The month's day settings, as the budget gives them. */
type Days = NonNullable<Budget['days']>;

const settingWords = (x: Setting) =>
  x.rule === 'last_working'
    ? 'The last working day'
    : `The ${ordinal(readers.num(x.day, 'day'))}`;
const short = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });

/**
 * The days from one day to another.
 *
 * @param a - The first day, "YYYY-MM-DD".
 * @param z - The last day, "YYYY-MM-DD".
 * @returns How many days apart they are.
 */
const len = (a: string, z: string) =>
  Math.round((Date.parse(z) - Date.parse(a)) / 864e5);

// More, by the month's name (3a, PR 4).
export function moreSheet(app: App, b: Budget, reload: () => void): void {
  const earner = may(app, 'draft');
  const d = b.days;
  const month = b.month;
  if (!month) return; // More is shown only in a month
  const inMonth: InMonth = {...b, month};
  const last = d?.planned.at(-1);
  const [early, undo] = [d?.early, d?.undo];
  const go = (path: string) => {
    app.closeSheet();
    app.go(path);
  };
  app.openSheet(
    () => html`<h2 class="title small">${monthWord(month.name)}</h2><div class="list kinds">
    ${earner && d ? item("Month's day", `${settingWords(d.now)}${last ? `; from ${monthWord(last.name)}, ${settingWords(last).toLowerCase()}` : ''}`, () => daySheet(app, inMonth, d, reload)) : nothing}
    ${earner && early ? item(`Start ${monthWord(early.name)} early`, `Today, not ${isoDay(early.planned)}`, () => earlySheet(app, month.name, early, reload)) : nothing}
    ${earner && undo ? item(`Undo starting ${monthWord(undo.name)} early`, undo.spent ? "Something's been spent from it already" : 'Only today', () => undoSheet(app, undo, reload), undo.spent) : nothing}
    ${item('The next 12 months', 'Live, month by month', () => go('/budget/projection'))}
    ${earner ? item('Drafts', b.drafts.length ? `${b.drafts.length} not live yet` : '', () => go('/budget/drafts')) : nothing}
    ${earner ? item('What-if', 'An income and where it goes', () => go('/budget/whatif')) : nothing}</div>
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Close</button></div>`
  );
}

// A new day from a month that hasn't started (16a; 1a, PR 4). The month before runs short or long to meet it.
function daySheet(app: App, b: InMonth, d: Days, reload: () => void): void {
  const day: Day = b.monthDay ?? 1;
  const months = Array.from({length: 12}, (slot, i) =>
    addMonths(b.month.next, i)
  );
  const v = {
    rule: d.now.rule === 'last_working',
    day: optNum(d.now.day, 'day') ?? 1,
    from: months[0],
  };
  const base: Schedule =
    typeof day === 'number' ? {base: day, days: [], early: []} : day;
  const after = (): Schedule => ({
    ...base,
    days: [
      ...base.days.filter(x => x.from < v.from),
      {
        from: v.from,
        ...(v.rule ? {rule: 'last_working' as const} : {day: v.day}),
      },
    ],
  });
  const preview = () => {
    const s = after();
    if (scheduleProblem(s))
      return html`<p class="help over">The month before would have no days. Pick a later month.</p>`;
    const first = namedStart(v.from, s);
    const prev = addMonths(v.from, -1);
    const prevStart = namedStart(prev, s);
    const end = new Date(Date.parse(`${first}T00:00:00Z`) - 864e5)
      .toISOString()
      .slice(0, 10);
    const was = len(plannedStart(prev, base), plannedStart(v.from, base));
    const runs = len(prevStart, first);
    return html`<p class="help">Each month then starts ${v.rule ? 'on the last working day before it' : `on the ${ordinal(v.day)}`}: ${monthWord(v.from)} on ${short(first)}, ${monthWord(addMonths(v.from, 1))} on ${short(namedStart(addMonths(v.from, 1), s))}.
      ${runs !== was ? `${monthWord(prev)} runs ${runs < was ? 'short' : 'long'}, to ${short(end)}.` : ''} Monthly heads get their whole amount in it.</p>`;
  };
  app.openSheet(
    () => html`<h2 class="title small">Month's day</h2>
    <div class="seg" role="radiogroup" aria-label="Month's day">
      <label><input type="radio" name="md-how" .checked=${!v.rule} @change=${() => {
        v.rule = false;
        app.requestUpdate();
      }}><span>A day</span></label>
      <label><input type="radio" name="md-how" .checked=${v.rule} @change=${() => {
        v.rule = true;
        app.requestUpdate();
      }}><span>The last working day</span></label></div>
    <div class="group">${
      v.rule
        ? nothing
        : html`<label class="field"><span>Day</span><input type="number" min="1" max="31" inputmode="numeric" .value=${String(v.day)}
        @input=${(e: Event) => {
          v.day = Math.min(
            31,
            Math.max(
              1,
              Number(readers.elementOf(e.target, HTMLInputElement).value) || 1
            )
          );
          app.requestUpdate();
        }}></label>`
    }
      <label class="field"><span>From</span><select @change=${(e: Event) => {
        v.from = readers.elementOf(e.target, HTMLSelectElement).value;
        app.requestUpdate();
      }}>
        ${months.map(m => html`<option value=${m} ?selected=${m === v.from}>${monthWord(m)}</option>`)}</select></label></div>
    ${preview()}
    <p class="small-note">Everyone sees it in the Log; the other earners are told.</p>
    ${offline(app, 'Changing the day needs')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
      <button class="pill" ?disabled=${app.busy || !app.online || !!scheduleProblem(after())} @click=${() =>
        app.run(async () => {
          await call(
            'setDay',
            app.current,
            v.from,
            v.rule ? {rule: 'last_working'} : {day: v.day},
            localDay()
          );
          app.closeSheet();
          reload();
        })}>Save</button></div>`
  );
}

// Starting next month early (16a): today, for that month only; its money is given now.
function earlySheet(
  app: App,
  monthName: string,
  e: {name: string; planned: string},
  reload: () => void
): void {
  const today = localDay();
  const name = monthWord(e.name);
  app.openSheet(
    () => html`<h2 class="title small">Start ${name} today?</h2>
    <p>Salary came early? ${name} starts today, ${isoDay(today)}, and its money is given now. ${monthWord(monthName)} ends yesterday.</p>
    <p class="help">You can undo it today, until something's spent from ${name}.</p>
    ${offline(app, 'Starting a month needs')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Not now</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          await call('startEarly', app.current, today);
          app.closeSheet();
          reload();
        })}>Start ${name}</button></div>`
  );
}

// Undoing it the same day, if nothing's been spent from it (4b, PR 4).
function undoSheet(app: App, undo: {name: string}, reload: () => void): void {
  const name = monthWord(undo.name);
  const was = addMonths(undo.name, -1);
  app.openSheet(
    () => html`<h2 class="title small">Undo starting ${name} early?</h2>
    <p>${monthWord(was)} goes on until ${name} starts as planned, and ${name}'s money waits until then.</p>
    ${offline(app, 'Undoing it needs')}${error(app.error)}
    <div class="actions"><button class="pill quiet" @click=${() => app.closeSheet()}>Cancel</button>
      <button class="pill" ?disabled=${app.busy || !app.online} @click=${() =>
        app.run(async () => {
          await call('undoEarly', app.current, localDay());
          app.closeSheet();
          reload();
        })}>Undo</button></div>`
  );
}
