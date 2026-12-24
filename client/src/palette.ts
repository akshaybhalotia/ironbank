import * as readers from './check.ts';
// The command palette's finding (step 6, part 5): every word typed must match the item's name or its kind's words;
// best first in each section, cut to its limit (5a), with the matched spans for the underline. Pure.

// How well text matches what someone typed, as search ranks it: 0 exact, 1 a word starts with it, 2 it's inside, else
// null. Case doesn't count; accents and vowel signs do.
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

const wordsOf = (q: string): string[] =>
  q.trim().toLowerCase().split(/\s+/u).filter(Boolean);

// Each word's rank against the name, or else the kind's words (one worse); null if any word matches neither.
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

// Where each word first appears in the name, joined where they touch.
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

// The sections for a query, each best first; `open` lists the sections shown in full ("and 12 more").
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

// Before typing: recent choices still there, newest first, then the common ones not among them (4a).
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

// A choice goes to the front; only IDs are kept (4a).
export const remember = (recent: string[], id: string): string[] =>
  [id, ...recent.filter(x => x !== id)].slice(0, RECENT_MAX * 4);
