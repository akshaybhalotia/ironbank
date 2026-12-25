// The stickers (design.md, Stamps and stickers, build.md, PR 8). The code
// calculates them from the records each time a screen draws. It never keeps
// them. Thus, if you delete the records that earned a sticker, the sticker goes
// away. Each sticker shows until the end of the month in which you earned it.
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
  // An export this month, after its reminder (step 6, part 3).
  backed_up: 'Backed up',
} as const;
export type Sticker = keyof typeof STICKER_WORDS;

export interface StickerHead {
  kind: string;
  currency: string;
  refill?: boolean;
  target?: number;
  months: Month[];
}

/**
 * Find the month that contains a day.
 *
 * @param months - The months, with the oldest first.
 * @param today - The day.
 * @returns The index of the last month that starts on or before the day, or 0
 *   if there is none.
 */
const current = (months: Month[], today: string): number => {
  const i = months.findLastIndex(m => m.start <= today);
  return i < 0 ? 0 : i;
};
/**
 * Calculate what a month spent, minus its refunds.
 *
 * @param m - The month.
 * @returns The net amount.
 */
const net = (m: Month) => m.spent - m.refunded;

/**
 * Tell if the spends of this month until now are at or below the expected rate.
 *
 * The code adds the monthly budget heads together, in each currency. The
 * expected amount is the money of their month × the days that went by ÷ the
 * days in the month. The result is never true on the first day of a month (3a).
 * It is also not true if no monthly head got money.
 *
 * @param heads - The budget heads.
 * @param today - The day today.
 * @param day - The number of today in the month (`n`), and the number of days
 *   in the month (`of`).
 * @returns True for the "On track" sticker.
 */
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

/**
 * Find the sticker for the last complete month of a monthly budget head.
 *
 * The month must end with money left, and the head must not spend more than it
 * got. The sticker is "Came in under", or 3, 6 or 12 months in a row. It is the
 * highest that the head reached (5a). A month that goes over starts the count
 * again.
 *
 * @param h - The budget head.
 * @param today - The day today.
 * @returns The sticker, or null if there is none.
 */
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

/**
 * Find the mark of a target that the head went past this month.
 *
 * If the head refills, what it holds counts toward the target. If not, all the
 * money that went into it counts (6a).
 *
 * @param h - The budget head.
 * @param today - The day today.
 * @returns The sticker for the mark, or null if there is none.
 */
export function milestone(h: StickerHead, today: string): Sticker | null {
  if (h.kind !== 'target' || !h.months.length) return null;
  const i = current(h.months, today);
  const m = h.months[i];
  const target = m.target ?? h.target ?? 0;
  if (target <= 0 || m.start > today) return null;
  /**
   * Calculate what counts toward the target in a month.
   *
   * @param x - The month, if there is one.
   * @returns What the head holds if it refills, or all the money that went in.
   */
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

/**
 * Find the day when the amount owed on a loan went to zero and stayed there.
 *
 * @param owedAtStart - What was owed at the start of the loan.
 * @param changes - The change of each entry to the amount owed. A change below
 *   zero decreases the amount owed.
 * @returns The day, or null while some of the amount is still owed.
 */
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
