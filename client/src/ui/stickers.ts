// Show stickers on the screens (PR 8).
// - Each sticker shows next to the item that earned it. It does not show on
//   text or on a button.
// - Each sticker is read only one time, as text (12a).
// - The first time that this device shows a sticker, the sticker goes on with
//   a short tilt and press (10a). With reduced motion, it has no tilt and
//   press.
// - Stickers are smaller on a narrow screen (11b).
import {html, nothing, type TemplateResult} from 'lit';
import {STICKER_WORDS, type Sticker} from '../stickers.ts';
import {call, saved} from './util.ts';
import {localDay} from './words.ts';
import type {Result} from '../tallybound.ts';

/** Which stickers a workspace has earned, as the engine says. */
export type Stickers = Result<'stickers'>;

const NONE: Stickers = {on: false, heads: {}, loans: {}};
/**
 * Get the stickers that the current workspace earned.
 *
 * @param app - The app state, with the ID of the current workspace.
 * @returns The stickers, or no stickers if the engine call fails.
 */
export const loadStickers = (app: {current: string}): Promise<Stickers> =>
  call('stickers', app.current, localDay()).catch(() => NONE);

const ICON: Partial<Record<Sticker, string>> = {
  under_3: 'star',
  under_6: 'star',
  under_12: 'star',
  goal: 'star',
  loan_paid_off: 'star',
  all_square: 'star',
  first_entry: 'star',
  backed_up: 'lock',
  halfway: 'flower',
  quarter: 'flower',
  three_quarters: 'flower',
};
// The stickers that show for the first time on this device, while this page
// is open.
const pressing = new Set<string>();
let pruned = false;
/**
 * Remove the keys of earlier months from local storage.
 *
 * Do this only one time while the page is open. Each key records only that a
 * sticker pressed on.
 *
 * @param month - The current month, as YYYY-MM.
 */
function prune(month: string): void {
  pruned = true;
  try {
    for (const k of Object.keys(localStorage))
      if (k.startsWith('tallybound.sticker.') && !k.endsWith(`.${month}`))
        localStorage.removeItem(k);
  } catch {
    // The browser refused the storage (a private window). Thus the browser
    // kept nothing, and the app has nothing to remove.
  }
}

/**
 * Show a sticker, if there is one.
 *
 * The `where` parameter names the place of the sticker. Thus each sticker
 * presses on only one time for each place and month.
 *
 * @param s - The sticker, or null or undefined if there is no sticker.
 * @param where - The name of the place of the sticker.
 * @param tint - The color class of the sticker.
 * @returns The sticker, or `nothing` if there is no sticker.
 */
export function sticker(
  s: Sticker | null | undefined,
  where: string,
  tint = 'acc'
): TemplateResult | typeof nothing {
  if (!s) return nothing;
  const month = localDay().slice(0, 7);
  if (!pruned) prune(month);
  const key = `sticker.${where}.${s}.${month}`;
  if (!saved.get(key)) {
    saved.set(key, '1');
    pressing.add(key);
  }
  const icon = ICON[s];
  return html`<span class="sticker inline ${tint} ${pressing.has(key) ? 'press' : ''}"><span class="vh">Sticker: </span>${icon ? html`<ib-icon name=${icon}></ib-icon>` : nothing}${STICKER_WORDS[s]}</span>`;
}
