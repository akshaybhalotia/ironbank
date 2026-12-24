// Where a long-term head's money sits (build.md, Long-term money; content rules version 10): what each account holds for
// it, how that differs from what it has saved, and what this month's list asks to move.

import {got} from './months.ts';

export type HeldRow = {account: string; n: number}; // below zero: the head owes that account (answer 13b)
export type MonthIn = {given: number; movedIn: number; movedOut: number}; // the head's month, as months.ts has it
export type HeadHeld = {
  held: number; // what its accounts hold together
  gap: number; // saved less held: above zero, not moved yet; below, its accounts hold more than it's saved
  toMove: number; // this month's list (5a): what reached it this month, less what's moved for it since, never more than the gap
};

// movedThisMonth: what transfers for the head dated this month added to what its accounts hold, together.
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

// The account its money goes into: one it owes first (13b), else the last one a transfer for it went into, else the one
// holding most of it; none the first time (6a).
export function into(rows: HeldRow[], lastTo: string | null): string | null {
  const owed = rows.filter(r => r.n < 0).toSorted((a, b) => a.n - b.n)[0];
  if (owed) return owed.account;
  if (lastTo) return lastTo;
  return (
    rows.filter(r => r.n > 0).toSorted((a, b) => b.n - a.n)[0]?.account ?? null
  );
}
