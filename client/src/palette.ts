// The search of the command palette (step 6, part 5). This file has no side
// effects.
// - Each word that a person types must match the name of the item or the words
//   of its kind.
// - Each section has the best items first, cut to its limit (5a).
// - Each item has the parts of the name that match, for the underline.
import * as readers from './check.ts';

/**
 * Rank how well text matches what a person typed, as a search ranks it.
 *
 * Case does not count. Accents and vowel signs count.
 *
 * @param query - What the person typed.
 * @param text - The text.
 * @returns 0 if they are the same, 1 if a word of the text starts with the
 *   query, 2 if the text contains it, or null if not.
 */
export function matchRank(query: string, text: string): 0 | 1 | 2 | null {
  const q = query.trim().toLowerCase();
  const t = text.toLowerCase();
  if (!q) return null;
  if (t === q) return 0;
  if (t.split(/[\s\p{P}]+/u).some(w => w.startsWith(q))) return 1;
  return t.includes(q) ? 2 : null;
}

export type Section = 'action' | 'place' | 'view';
export type Item = {
  id: string;
  section: Section;
  label: string;
  words?: string;
  meta?: string;
  key?: string;
};
export type Found<T extends Item> = {item: T; marks: Array<[number, number]>};
export type Part<T extends Item> = {
  section: Section;
  found: Array<Found<T>>;
  more: number;
};

export const SECTIONS: Section[] = ['action', 'place', 'view'];
export const LIMITS: Record<Section, number> = {action: 5, place: 8, view: 5};
export const RECENT_MAX = 5;

/**
 * Split a query into its words, in lowercase.
 *
 * @param q - The query.
 * @returns The words.
 */
const wordsOf = (q: string): string[] =>
  q.trim().toLowerCase().split(/\s+/u).filter(Boolean);

/**
 * Score an item for a query.
 *
 * Each word gets its rank against the name. If the name does not match, the
 * word gets its rank against the words of the kind, plus one. A query that is
 * the same as the name gets one less.
 *
 * @param query - The query.
 * @param item - The item.
 * @returns The score (lower is better), or null if a word matches neither.
 */
export function score(query: string, item: Item): number | null {
  const words = wordsOf(query);
  if (!words.length) return null;
  let total = 0;
  for (const w of words) {
    const r = matchRank(w, item.label);
    const extra = item.words ? matchRank(w, item.words) : null;
    if (r === null && extra === null) return null;
    total += r ?? readers.num(extra) + 1;
  }
  return total + (matchRank(query, item.label) === 0 ? -1 : 0);
}

/**
 * Find where each word first occurs in the name.
 *
 * The code joins the parts that touch or overlap.
 *
 * @param query - The query.
 * @param label - The name.
 * @returns The start and the end of each part, in order.
 */
export function marks(query: string, label: string): Array<[number, number]> {
  const low = label.toLowerCase();
  const out: Array<[number, number]> = [];
  for (const w of wordsOf(query)) {
    const starts = [...low.matchAll(/[\s\p{P}]+/gu)].map(
      m => m.index + m[0].length
    );
    const at = [0, ...starts].find(i => low.startsWith(w, i)) ?? low.indexOf(w);
    if (at >= 0) out.push([at, at + w.length]);
  }
  out.sort((a, b) => a[0] - b[0]);
  const joined: Array<[number, number]> = [];
  for (const m of out) {
    const last = joined.at(-1);
    if (last && m[0] <= last[1]) last[1] = Math.max(last[1], m[1]);
    else joined.push([...m]);
  }
  return joined;
}

/**
 * Find the items for a query, in sections. Each section has the best items
 * first.
 *
 * @param items - All the items.
 * @param query - The query.
 * @param open - The sections that show all their items ("and 12 more").
 * @returns The sections that have items, with the number of items that each
 *   section does not show.
 */
export function find<T extends Item>(
  items: T[],
  query: string,
  open: Section[] = []
): Array<Part<T>> {
  const ranked = items
    .map((item, i) => ({item, i, s: score(query, item)}))
    .filter(x => x.s !== null)
    .toSorted(
      (a, b) =>
        a.s! - b.s! || a.item.label.length - b.item.label.length || a.i - b.i
    );
  return SECTIONS.map(section => {
    const all = ranked.filter(x => x.item.section === section);
    const shown = open.includes(section) ? all : all.slice(0, LIMITS[section]);
    return {
      section,
      found: shown.map(x => ({
        item: x.item,
        marks: marks(query, x.item.label),
      })),
      more: all.length - shown.length,
    };
  }).filter(p => p.found.length);
}

/**
 * List the items to show before a person types (4a).
 *
 * First come the recent choices that are still available, with the newest
 * first. Then come the common items that are not in that list.
 *
 * @param items - All the items.
 * @param recent - The IDs of the recent choices, with the newest first.
 * @param common - The IDs of the common items.
 * @returns The items.
 */
export function before<T extends Item>(
  items: T[],
  recent: string[],
  common: string[]
): T[] {
  const byId = new Map(items.map(x => [x.id, x]));
  const out = recent
    .map(id => byId.get(id))
    .filter((x): x is T => !!x)
    .slice(0, RECENT_MAX);
  for (const id of common) {
    const x = byId.get(id);
    if (x && !out.includes(x)) out.push(x);
  }
  return out;
}

/**
 * Put a choice at the front of the recent choices (4a).
 *
 * The list keeps only IDs.
 *
 * @param recent - The IDs of the recent choices.
 * @param id - The ID of the choice.
 * @returns The new list.
 */
export const remember = (recent: string[], id: string): string[] =>
  [id, ...recent.filter(x => x !== id)].slice(0, RECENT_MAX * 4);
