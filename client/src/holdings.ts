// Where the money of a long-term budget head is (build.md, Long-term money,
// content rules version 10). This file calculates these values:
// - What each account holds for the head.
// - The difference between that and what the head has saved.
// - What the list of this month tells you to move.

import {got} from './months.ts';

// Below zero, the head owes that account (answer 13b).
export type HeldRow = {account: string; n: number};
// The month of the head, as months.ts has it.
export type MonthIn = {given: number; movedIn: number; movedOut: number};
export type HeadHeld = {
  held: number; // the total that its accounts hold
  // Saved minus held. Above zero, this money did not move yet. Below zero, its
  // accounts hold more than it saved.
  gap: number;
  // The list of this month (5a). This is what the head got this month, minus
  // what moved for it after that. It is never more than the gap.
  toMove: number;
};

/**
 * Calculate where the money of a long-term budget head is.
 *
 * @param saved - What the head has saved.
 * @param month - The month of the head, or null if it has none.
 * @param rows - What each account holds for the head.
 * @param movedThisMonth - The total that transfers for the head, with a date in
 *   this month, added to what its accounts hold.
 * @returns What its accounts hold, the gap, and what to move this month.
 */
export function headHeld(
  saved: number,
  month: MonthIn | null,
  rows: HeldRow[],
  movedThisMonth: number
): HeadHeld {
  const held = rows.reduce((sum, r) => sum + r.n, 0);
  const gap = saved - held;
  const reached = month ? got(month) : 0;
  return {
    held,
    gap,
    toMove: Math.max(0, Math.min(gap, reached - movedThisMonth)),
  };
}

/**
 * Find the account that the money of a budget head goes into.
 *
 * The first choice is an account that the head owes (13b). The second choice
 * is the last account that a transfer for the head went into. The third choice
 * is the account that holds most of its money. The first time, there is no
 * account (6a).
 *
 * @param rows - What each account holds for the head.
 * @param lastTo - The last account that a transfer for the head went into, or
 *   null.
 * @returns The account, or null if there is none.
 */
export function into(rows: HeldRow[], lastTo: string | null): string | null {
  const owed = rows.filter(r => r.n < 0).toSorted((a, b) => a.n - b.n)[0];
  if (owed) return owed.account;
  if (lastTo) return lastTo;
  return (
    rows.filter(r => r.n > 0).toSorted((a, b) => b.n - a.n)[0]?.account ?? null
  );
}
