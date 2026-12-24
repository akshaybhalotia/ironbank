// Stickers on screens (PR 8): each beside what earned it, never over text or a button; read once as text (12a); stuck on with a
// short tilt-and-press the first time this device shows it (10a), none with reduced motion; smaller on a narrow screen (11b).
import {html, nothing, type TemplateResult} from 'lit';
import {STICKER_WORDS, type Sticker} from '../stickers.ts';
import {call, saved} from './util.ts';
import {localDay} from './words.ts';
import type {Result} from '../ironbank.ts';

/** Which stickers a workspace has earned, as the engine says. */
export type Stickers = Result<'stickers'>;

const NONE: Stickers = {on: false, heads: {}, loans: {}};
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
const pressing = new Set<string>(); // shown for the first time on this device, while this page is open
let pruned = false;
// Earlier months' keys go, once a page: each records only that a sticker has pressed on.
function prune(month: string): void {
  pruned = true;
  try {
    for (const k of Object.keys(localStorage))
      if (k.startsWith('ironbank.sticker.') && !k.endsWith(`.${month}`))
        localStorage.removeItem(k);
  } catch {
    // storage refused (a private window): nothing kept, nothing to drop
  }
}

// `where` names its place, so each sticker presses on once per place and month.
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
