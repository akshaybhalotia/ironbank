// The menu of the Budget and the month's day (step 5, part 4).
// - The month's day from a given month: a day, or the last working day (16a).
// - Start the next month early, and undo this on the same day (4b, PR 4).
// All the other items in the menu open their own screens (3a).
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

/**
 * Show one item of the menu.
 *
 * @param what - The name of the item.
 * @param meta - The line under the name, or empty text.
 * @param go - The function that opens the item.
 * @param off - True if the user cannot select the item.
 * @returns The item.
 */
const item = (
  what: string,
  meta: string,
  go: () => void,
  off = false
) => html`<button type="button" class="item" ?disabled=${off} @click=${go}>
    <span><span class="what">${what}</span>${meta ? html`<span class="meta">${meta}</span>` : nothing}</span><span></span></button>`;
/**
 * The month's day of the budget, as the menu tells it: a day, or the last
 * working day.
 */
type Setting = {rule?: string; day?: unknown};
/** The budget, with the month that it is in. */
type InMonth = Budget & {month: NonNullable<Budget['month']>};
/** The settings of the month's day, as the budget gives them. */
type Days = NonNullable<Budget['days']>;

/**
 * Tell the month's day in words.
 *
 * @param x - The setting.
 * @returns "The last working day", or the day, for example "The 5th".
 * @throws Malformed if the setting is not the last working day and has no day.
 */
const settingWords = (x: Setting) =>
  x.rule === 'last_working'
    ? 'The last working day'
    : `The ${ordinal(readers.num(x.day, 'day'))}`;
/**
 * Write a day in a short form, for example "Mon 5 Jan".
 *
 * @param iso - The day, as YYYY-MM-DD.
 * @returns The day in the short form.
 */
const short = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });

/**
 * Count the days from one day to another.
 *
 * @param a - The first day, "YYYY-MM-DD".
 * @param z - The last day, "YYYY-MM-DD".
 * @returns The number of days between the two days.
 */
const len = (a: string, z: string) =>
  Math.round((Date.parse(z) - Date.parse(a)) / 864e5);

/**
 * Open the More sheet, which opens from the name of the month (3a, PR 4).
 *
 * @param app - The app.
 * @param b - The budget.
 * @param reload - The function that loads the budget again.
 */
export function moreSheet(app: App, b: Budget, reload: () => void): void {
  const earner = may(app, 'draft');
  const d = b.days;
  const month = b.month;
  if (!month) return; // The app shows More only in a month.
  const inMonth: InMonth = {...b, month};
  const last = d?.planned.at(-1);
  const [early, undo] = [d?.early, d?.undo];
  /**
   * Close the sheet, and go to a path.
   *
   * @param path - The path.
   */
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

/**
 * Open the sheet that sets a new month's day from a month that did not start.
 *
 * The month before becomes shorter or longer. Thus it ends where the new day
 * starts (16a, and 1a, PR 4).
 *
 * @param app - The app.
 * @param b - The budget, with its month.
 * @param d - The settings of the month's day.
 * @param reload - The function that loads the budget again.
 */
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
  /**
   * Make the schedule with the new day.
   *
   * @returns The schedule: the earlier days, then the new day from the
   *   selected month.
   */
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
  /**
   * Show how the months start with the new day.
   *
   * @returns The text, or a warning if the month before would have no days.
   */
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
            Math.max(1, Number(readers.fieldValue(e.target)) || 1)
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

/**
 * Open the sheet that starts the next month early (16a).
 *
 * The month starts today. This change is only for that month. The month gets
 * its money now.
 *
 * @param app - The app.
 * @param monthName - The name of the current month.
 * @param e - The next month: its name and its planned start.
 * @param reload - The function that loads the budget again.
 */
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

/**
 * Open the sheet that undoes the early start of a month (4b, PR 4).
 *
 * The user can undo it on the same day, if nothing was spent from the month.
 *
 * @param app - The app.
 * @param undo - The month that started early.
 * @param reload - The function that loads the budget again.
 */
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
