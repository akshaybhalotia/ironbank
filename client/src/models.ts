// The budget models (step 5, part 1, version 20). Each draft that a member made
// live is a model. A model is the full budget from its month (2b). A month
// reads the latest model that starts on or before the start of the month.
// Before the first model, a month reads the own fields of the budget heads and
// of the workspace.
import {PLAN_KEYS} from './content.ts';
import {fields, fieldsList, type Fields, hex, isFields, same} from './wire.ts';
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

/**
 * Read the models, with the oldest first.
 *
 * If two models have the same month, the model that was brought up to date
 * after the other model comes later (2a).
 *
 * @param list - The records of the models, with their IDs.
 * @returns The models, in order.
 * @throws Malformed if a field of a model does not have the correct type.
 */
export function modelsOf(list: Array<{id: string; fields: Fields}>): Model[] {
  const out = list.map(({id, fields: m}) => ({
    id,
    from: readers.str(m.from),
    reason: readers.str(m.reason),
    base: m.base ? hex(readers.bytes(m.base)) : null,
    draft: hex(readers.bytes(m.draft)),
    heads: Object.fromEntries(
      Object.entries(fields(m.heads, 'heads')).map(([k, v]) => [
        k,
        fields(v, 'heads'),
      ])
    ),
    ratio: m.ratio === undefined ? undefined : fieldsList(m.ratio, 'ratio'),
    expected: readers.opt(readers.num)(m.expected),
    changed: readers.listOf(m.changed ?? [], readers.str),
  }));
  /**
   * Count the models of the same month that a model is based on, through its
   * base.
   *
   * @param x - The model.
   * @param seen - The number of steps until now. This stops a loop.
   * @returns The number of models below this model.
   */
  const depth = (x: Model, seen = 0): number =>
    seen > out.length
      ? seen
      : (() => {
          const b = out.find(y => y.id === x.base && y.from === x.from);
          return b ? 1 + depth(b, seen + 1) : 0;
        })();
  return out.toSorted(
    (a, b) =>
      a.from.localeCompare(b.from) ||
      depth(a) - depth(b) ||
      a.id.localeCompare(b.id)
  );
}

/**
 * Find the model that a month reads.
 *
 * @param models - The models, with the oldest first.
 * @param start - The first day of the month.
 * @returns The latest model from on or before `start`, or null if there is
 *   none.
 */
export const modelAt = (models: Model[], start: string): Model | null =>
  models.findLast(m => m.from <= start) ?? null;

/**
 * Add the entries of each model to a list "from a day", in the order of the
 * days.
 *
 * Examples of these lists are the ratio of Home, the own shares of a budget
 * head, and the expected income. If a model has an entry for the same day as
 * an entry in the list, the entry of the model replaces it.
 *
 * @param own - The list of the record itself.
 * @param add - The entries from the models.
 * @returns The list, in the order of the days.
 * @throws Malformed if an entry has no `from` text.
 */
function merged(own: Fields[], add: Fields[]): Fields[] {
  const by = new Map<string, Fields>();
  for (const x of [...own, ...add]) by.set(readers.str(x.from), x);
  return [...by.values()].toSorted((a, b) =>
    readers.str(a.from).localeCompare(readers.str(b.from))
  );
}

/**
 * Add the data from the models to the fields of a budget head.
 *
 * The result has these items:
 * - The plans of the head from each model. months.ts reads them month by month.
 * - The own shares of the head from the month of each model.
 * - The answer for a target that a draft gave. It counts from the month of its
 *   model (1b in round 2).
 *
 * @param h - The fields of the head.
 * @param id - The ID of the head.
 * @param models - The models, with the oldest first.
 * @returns The fields with the data from the models, or the same fields if no
 *   model has the head.
 * @throws Malformed if a list in the fields is not correct.
 */
export function headWithModels(h: Fields, id: string, models: Model[]): Fields {
  const plans: Fields[] = models
    .filter(m => m.heads[id])
    .map(m => ({from: m.from, ...m.heads[id]}));
  if (!plans.length) return h;
  const reshared = plans.flatMap(p =>
    Array.isArray(p.shares) && p.shares.length
      ? [{from: p.from, shares: p.shares}]
      : []
  );
  const answers = plans.flatMap(p =>
    isFields(p.answer) && p.answer.choice
      ? [{month: p.from, ...p.answer, model: true}]
      : []
  );
  // Version 21: the stop comes from the first model that stops the head.
  const stop = plans.find(p => isFields(p.stop) && p.stop.how);
  return {
    ...h,
    plans,
    ...(stop ? {stop: {from: stop.from, ...fields(stop.stop)}} : {}),
    ...(reshared.length && Array.isArray(h.shares) && h.shares.length
      ? {reshared: merged(fieldsList(h.reshared ?? []), reshared)}
      : {}),
    ...(answers.length
      ? {choices: [...fieldsList(h.choices ?? []), ...answers]}
      : {}),
  };
}

/**
 * Add the ratio and the expected income of each model to the own record of the
 * workspace, from the month of the model.
 *
 * @param w - The record of the workspace.
 * @param models - The models, with the oldest first.
 * @returns The record with the data from the models, or the same record if
 *   there are no models.
 * @throws Malformed if a list in the record is not correct.
 */
export function workspaceWithModels(w: Fields, models: Model[]): Fields {
  if (!models.length) return w;
  const ratio = models.flatMap(m =>
    m.ratio?.length ? [{from: m.from, shares: m.ratio}] : []
  );
  const expected = models
    .filter(m => m.expected)
    .map(m => ({from: m.from, amount: readers.num(m.expected)}));
  return {
    ...w,
    ...(ratio.length ? {ratio: merged(fieldsList(w.ratio ?? []), ratio)} : {}),
    ...(expected.length
      ? {expected: merged(fieldsList(w.expected ?? []), expected)}
      : {}),
  };
}

export {PLAN_KEYS}; // from PLAN in content.ts (review C.2.4)
/**
 * Get the values of a budget head as a draft that starts at `start` plans them.
 *
 * These are the own values of the head, as the latest model on or before
 * `start` left them.
 *
 * @param h - The fields of the head.
 * @param id - The ID of the head.
 * @param models - The models, with the oldest first.
 * @param start - The first day of the draft.
 * @returns The values of the plan.
 * @throws Malformed if a field of the head does not have the correct type.
 */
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
    const c = fieldsList(h.choices ?? []).reduce<{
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
  const reshared = fieldsList(h.reshared ?? [])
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

/**
 * Tell if two plans have the same values.
 *
 * The keys can be in any order (review C.2.10).
 *
 * @param a - The first plan.
 * @param b - The second plan.
 * @returns True if each plan key has the same value in the two plans.
 */
export const samePlan = (a: Fields, b: Fields): boolean =>
  PLAN_KEYS.every(k => same(a[k], b[k]));
