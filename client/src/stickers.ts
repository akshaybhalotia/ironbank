// Stickers (design.md, Stamps and stickers; build.md, PR 8): worked out from what's recorded each time a screen draws, never
// stored, so deleting what earned one takes it away. Each shows until the month it was earned in ends.
import {got, type Month} from './months.ts';

export const STICKER_WORDS = {
  on_track: 'On track',
  came_in_under: 'Came in under',
  under_3: '3 months under',
  under_6: '6 months under',
  under_12: '12 months under',
  quarter: 'Quarter there',
  halfway: 'Halfway there',
  three_quarters: 'Three-quarters there',
  goal: 'Goal reached',
  fresh_page: 'Fresh page!',
  first_entry: 'First entry',
  loan_paid_off: 'Loan paid off',
  all_square: 'All square',
  backed_up: 'Backed up', // an export this month, after its reminder (step 6, part 3)
} as const;
export type Sticker = keyof typeof STICKER_WORDS;

export interface StickerHead {
  kind: string;
  currency: string;
  refill?: boolean;
  target?: number;
  months: Month[];
}

const current = (months: Month[], today: string): number => {
  const i = months.findLastIndex(m => m.start <= today);
  return i < 0 ? 0 : i;
};
// What a month spent, less its refunds.
const net = (m: Month) => m.spent - m.refunded;

// Spending so far this month, over monthly heads, at or below the expected pace: their month's money × days gone ÷ days in
// the month, in each currency. Not on a month's first day (3a), nor with no monthly head that got anything.
export function onTrack(
  heads: StickerHead[],
  today: string,
  day: {n: number; of: number}
): boolean {
  if (day.n <= 1) return false;
  const by = new Map<string, {spent: number; of: number}>();
  for (const h of heads) {
    if (h.kind !== 'monthly' || !h.months.length) continue;
    const m = h.months[current(h.months, today)];
    if (m.start > today) continue;
    const x = by.get(h.currency) ?? {spent: 0, of: 0};
    [x.spent, x.of] = [x.spent + net(m), x.of + got(m)];
    by.set(h.currency, x);
  }
  const all = [...by.values()];
  return (
    all.some(x => x.of > 0) && all.every(x => x.spent * day.of <= x.of * day.n)
  );
}

// A monthly head's last ended month, ended with money left and within what it got: Came in under, or 3, 6 or 12 in a row,
// the highest reached (5a). A month over starts the count again.
export function cameInUnder(h: StickerHead, today: string): Sticker | null {
  if (h.kind !== 'monthly') return null;
  const ended = h.months.slice(0, current(h.months, today));
  let run = 0;
  for (
    let i = ended.length - 1;
    i >= 0 && ended[i].left > 0 && net(ended[i]) <= got(ended[i]);
    i--
  )
    run++;
  if (!run) return null;
  return run >= 12
    ? 'under_12'
    : run >= 6
      ? 'under_6'
      : run >= 3
        ? 'under_3'
        : 'came_in_under';
}

// A target's mark crossed this month, by what counts toward it: what it holds if it refills, else all that's been put in (6a).
export function milestone(h: StickerHead, today: string): Sticker | null {
  if (h.kind !== 'target' || !h.months.length) return null;
  const i = current(h.months, today);
  const m = h.months[i];
  const target = m.target ?? h.target ?? 0;
  if (target <= 0 || m.start > today) return null;
  const reached = (x: Month | undefined) =>
    x ? (h.refill ? x.left : x.put) : 0;
  const [was, now] = [reached(h.months[i - 1]), reached(m)];
  for (const [mark, s] of [
    [1, 'goal'],
    [0.75, 'three_quarters'],
    [0.5, 'halfway'],
    [0.25, 'quarter'],
  ] as const) {
    if (was < target * mark && now >= target * mark) return s;
  }
  return null;
}

// The day what's owed on a loan reached zero and stayed there, from what was owed at its start and each entry's change to
// it (below zero pays it down), or null while some is still owed.
export function paidOffOn(
  owedAtStart: number,
  changes: Array<{date: string; n: number}>
): string | null {
  let owed = owedAtStart;
  let on: string | null = null;
  const byDay = new Map<string, number>();
  for (const c of changes) byDay.set(c.date, (byDay.get(c.date) ?? 0) + c.n);
  for (const d of [...byDay.keys()].toSorted()) {
    const before = owed;
    owed += byDay.get(d)!;
    if (owed <= 0 && before > 0) on = d;
  }
  return owed <= 0 ? on : null;
}
