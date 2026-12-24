// Budget models (step 5, part 1; version 20): each draft made live is a model, the whole budget from its month (2b).
// A month reads the latest model from on or before its start; before the first, the heads' and workspace's own fields.
import {PLAN_KEYS} from './content.ts';
import {type Fields, hex, same, type Value} from './wire.ts';
import * as readers from './check.ts';

export interface Model {
  id: string;
  from: string;
  reason: string;
  base: string | null;
  draft: string;
  heads: Record<string, Fields>;
  ratio?: Fields[];
  expected?: number;
  changed: string[];
}

// Oldest first; of two from the same month, the one brought up to date after the other is later (2a).
export function modelsOf(list: {id: string; fields: Fields}[]): Model[] {
  const out = list.map(({id, fields: m}) => ({
    id,
    from: readers.str(m.from),
    reason: readers.str(m.reason),
    base: m.base ? hex(readers.bytes(m.base)) : null,
    draft: hex(readers.bytes(m.draft)),
    heads: m.heads as Record<string, Fields>,
    ratio: m.ratio as Fields[] | undefined,
    expected: readers.opt(readers.num)(m.expected),
    changed: readers.listOf(m.changed ?? [], readers.str),
  }));
  const depth = (x: Model, seen = 0): number =>
    seen > out.length
      ? seen
      : (() => {
          const b = out.find(y => y.id === x.base && y.from === x.from);
          return b ? 1 + depth(b, seen + 1) : 0;
        })();
  return out.sort(
    (a, b) =>
      a.from.localeCompare(b.from) ||
      depth(a) - depth(b) ||
      a.id.localeCompare(b.id)
  );
}

// The model a month starting `start` reads, if any.
export const modelAt = (models: Model[], start: string): Model | null =>
  models.findLast(m => m.from <= start) ?? null;

// A list "from a day" (Home's ratio, a head's own shares, expected income) with each model's entry added, by day; a
// model's entry wins over one from the same day.
function merged(own: Fields[], add: Fields[]): Fields[] {
  const by = new Map<string, Fields>();
  for (const x of [...own, ...add]) by.set(readers.str(x.from), x);
  return [...by.values()].sort((a, b) =>
    readers.str(a.from).localeCompare(readers.str(b.from))
  );
}

// A budget head's fields with its plans from each model (months.ts reads them month by month), its own shares from
// each model's month, and a target's answer given in a draft counted from its model's month (1b in round 2).
export function headWithModels(h: Fields, id: string, models: Model[]): Fields {
  const plans: Fields[] = models
    .filter(m => m.heads[id])
    .map(m => ({from: m.from, ...m.heads[id]}));
  if (!plans.length) return h;
  const reshared = plans
    .filter(p => Array.isArray(p.shares) && (p.shares as Value[]).length)
    .map(p => ({from: p.from, shares: p.shares as Value}));
  const answers = plans
    .filter(p => (p.answer as Fields | undefined)?.choice)
    .map(p => ({month: p.from, ...(p.answer as Fields), model: true}));
  const stop = plans.find(p => (p.stop as Fields | undefined)?.how); // version 21: from the first model that stops it
  return {
    ...h,
    plans,
    ...(stop ? {stop: {from: stop.from, ...(stop.stop as Fields)}} : {}),
    ...(reshared.length &&
    Array.isArray(h.shares) &&
    (h.shares as Value[]).length
      ? {reshared: merged((h.reshared ?? []) as Fields[], reshared)}
      : {}),
    ...(answers.length
      ? {choices: [...((h.choices ?? []) as Fields[]), ...answers]}
      : {}),
  };
}

// The workspace's own record with each model's ratio and expected income added from its month.
export function workspaceWithModels(w: Fields, models: Model[]): Fields {
  if (!models.length) return w;
  const ratio = models
    .filter(m => m.ratio?.length)
    .map(m => ({from: m.from, shares: m.ratio as Value}));
  const expected = models
    .filter(m => m.expected)
    .map(m => ({from: m.from, amount: readers.num(m.expected)}));
  return {
    ...w,
    ...(ratio.length
      ? {ratio: merged((w.ratio ?? []) as Fields[], ratio)}
      : {}),
    ...(expected.length
      ? {expected: merged((w.expected ?? []) as Fields[], expected)}
      : {}),
  };
}

// A head's values as a draft starting `start` plans them: its own, as the latest model before then left them.
export {PLAN_KEYS}; // from content.ts's PLAN (review C.2.4)
export function planAt(
  h: Fields,
  id: string,
  models: Model[],
  start: string
): Fields {
  const m = models.findLast(x => x.from <= start && x.heads[id]);
  const own: Fields = {};
  for (const k of PLAN_KEYS) if (h[k] !== undefined) own[k] = h[k];
  if (h.kind === 'target') {
    const c = ((h.choices ?? []) as Fields[]).reduce<{
      target: number;
      by: string;
    }>(
      (x, y) => ({
        target: readers.opt(readers.num)(y.target) ?? x.target,
        by: readers.opt(readers.str)(y.by) ?? x.by,
      }),
      {target: readers.num(h.target), by: readers.str(h.by)}
    );
    [own.target, own.by] = [c.target, c.by];
  }
  const reshared = ((h.reshared ?? []) as Fields[])
    .filter(r => readers.str(r.from) <= start)
    .at(-1);
  if (reshared) own.shares = reshared.shares;
  if (!m) return own;
  const p = {...m.heads[id]};
  delete p.note;
  delete p.answer;
  delete p.stop;
  return {...own, ...p};
}

export const samePlan = (a: Fields, b: Fields): boolean =>
  PLAN_KEYS.every(k => same(a[k], b[k])); // keys in any order (review C.2.10)
