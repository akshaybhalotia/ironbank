// Home and its members (build.md, Home's ratio, Your Home head, Home's income
// check). This file calculates what each member must give, month by month. It
// has no side effects: the engine reads the household and gives plain values to
// it. Members are user IDs in hex.

import {monthName, monthStart, nextStart, type Day} from './months.ts';
import {SHARES} from './limits.ts';

export interface Part {
  member: string;
  part: number;
} // in 0.01 percent units. The parts of a list make a total of 10,000.
export interface Ratio {
  from: string;
  shares: Part[];
}
export interface ShareHead {
  name: string;
  currency: string;
  shares?: Part[]; // its own shares, if it had them when it was added
  reshared?: Ratio[]; // its own shares, from later days
  // What it gets each month (headMonths), in its own currency.
  months: Array<{start: string; given: number}>;
  // Its amount in the main currency, when its own currency is different. If
  // this is missing, the amount does not count in the main currency.
  inMain?: (n: number) => number;
}

/**
 * Find the parts that apply in the month that starts at `start`.
 *
 * A ratio that a member set during a month, or before it, applies to that
 * month. The first ratio also applies to each month before it, because heads
 * come after it. The own shares of a head come first. If there is no ratio, the
 * only member gets all of it. (build.md, Months: a household with one member
 * can have no ratio.)
 *
 * @param h - The budget head.
 * @param ratio - The ratios of Home, with the oldest first.
 * @param start - The first day of the month.
 * @param day - The month's day.
 * @param only - The only member, or null.
 * @returns The parts, or an empty list if there is no ratio and no only member.
 */
export function partsFor(
  h: ShareHead,
  ratio: Ratio[],
  start: string,
  day: Day,
  only: string | null
): Part[] {
  const end = nextStart(start, day);
  /**
   * Find the latest ratio that starts before the end of the month.
   *
   * @param list - The ratios, with the oldest first.
   * @returns That ratio, or the first ratio if none starts before the end.
   */
  const latest = (list: Ratio[]) => list.findLast(x => x.from < end) ?? list[0];
  if (h.reshared?.length && h.reshared[0].from < end)
    return latest(h.reshared).shares;
  if (h.shares?.length) return h.shares;
  if (ratio.length) return latest(ratio).shares;
  return only ? [{member: only, part: SHARES}] : [];
}

/**
 * Divide an amount by parts. The total of the results is exactly the amount.
 *
 * Each member gets the whole units that its part gives. The remainder goes one
 * unit at a time to the largest remainders. If two are equal, the one that
 * comes first in the list gets the unit first.
 *
 * @param amount - The amount, in the smallest unit.
 * @param parts - The parts.
 * @returns The amount for each member, or an empty map if the parts total 0.
 */
export function split(amount: number, parts: Part[]): Map<string, number> {
  const out = new Map<string, number>();
  const total = parts.reduce((s, p) => s + p.part, 0);
  if (!total) return out;
  const exact = parts.map(p => (amount * p.part) / total);
  const floor = exact.map(x => Math.floor(x));
  let left = amount - floor.reduce((s, x) => s + x, 0);
  const order = exact
    .map((x, i) => ({i, r: x - floor[i]}))
    .toSorted((a, b) => b.r - a.r || a.i - b.i);
  for (const {i} of order) {
    if (left <= 0) break;
    floor[i] += 1;
    left -= 1;
  }
  parts.forEach((p, i) =>
    out.set(p.member, (out.get(p.member) ?? 0) + floor[i])
  );
  return out;
}

export interface MemberShare {
  amount: number;
  main: number;
  heads: Array<{name: string; amount: number}>;
}
export interface ShareMonth {
  start: string;
  currency: string;
  byMember: Map<string, MemberShare>;
}

/**
 * Calculate the share of each member of the budget heads of the household.
 *
 * The result is by month and by currency, with the oldest first. It has the
 * part of each head. `main` is the share in the main currency. For a head in a
 * different currency, the rate comes from its two amounts.
 *
 * @param heads - The budget heads.
 * @param ratio - The ratios of Home, with the oldest first.
 * @param day - The month's day.
 * @param only - The only member, or null.
 * @returns The shares, by month and currency.
 */
export function shareMonths(
  heads: ShareHead[],
  ratio: Ratio[],
  day: Day,
  only: string | null
): ShareMonth[] {
  const at = new Map<string, ShareMonth>();
  for (const h of heads) {
    for (const m of h.months) {
      if (m.given <= 0) continue;
      const key = `${m.start} ${h.currency}`;
      const month = at.get(key) ?? {
        start: m.start,
        currency: h.currency,
        byMember: new Map(),
      };
      at.set(key, month);
      for (const [member, n] of split(
        m.given,
        partsFor(h, ratio, m.start, day, only)
      )) {
        if (n <= 0) continue;
        const s = month.byMember.get(member) ?? {amount: 0, main: 0, heads: []};
        month.byMember.set(member, s);
        s.amount += n;
        s.main += h.inMain ? h.inMain(n) : n;
        s.heads.push({name: h.name, amount: n});
      }
    }
  }
  return [...at.values()].toSorted(
    (a, b) =>
      a.start.localeCompare(b.start) || a.currency.localeCompare(b.currency)
  );
}

// The income check of Home, for each member (build.md, Home's income check,
// answers 7b, 7d and 12). All amounts are in the main currency:
// - What the member must give this month.
// - What the member gave.
// - The total from the start of their share until now.
export interface Handing {
  member: string;
  share: number;
  handed: number;
  carried: number;
  toGo: number;
}
/**
 * Calculate the income check of Home for each member.
 *
 * @param shares - The shares, from `shareMonths`.
 * @param handed - The money that a member gave to the household (above zero),
 *   or got back from it, on its date, in the main currency.
 * @param members - The members, in their order.
 * @param day - The month's day.
 * @param today - The day today.
 * @returns The month, its name, and the check for each member.
 */
export function handing(
  shares: ShareMonth[],
  handed: Array<{date: string; member: string; n: number}>,
  members: string[],
  day: Day,
  today: string
): {start: string; name: string; byMember: Handing[]} {
  const now = monthStart(today, day);
  const end = nextStart(now, day);
  const totals = new Map<
    string,
    {before: number; share: number; handed: number}
  >();
  /**
   * Get the totals of a member, and make them if they are new.
   *
   * @param m - The member.
   * @returns The totals.
   */
  const get = (m: string) =>
    totals.get(m) ?? totals.set(m, {before: 0, share: 0, handed: 0}).get(m)!;
  for (const month of shares) {
    if (month.start > now) continue;
    for (const [member, s] of month.byMember) {
      if (month.start === now) get(member).share += s.main;
      else get(member).before += s.main;
    }
  }
  for (const h of handed) {
    if (h.date >= end) continue;
    if (h.date >= now) get(h.member).handed += h.n;
    else get(h.member).before -= h.n;
  }
  const order = [
    ...members,
    ...[...totals.keys()].filter(m => !members.includes(m)),
  ]; // then each person who is not in `members`
  return {
    start: now,
    name: monthName(now, day),
    byMember: order
      .filter(m => totals.has(m))
      .map(member => {
        const t = totals.get(member)!;
        return {
          member,
          share: t.share,
          handed: t.handed,
          carried: t.before,
          toGo: t.before + t.share - t.handed,
        };
      }),
  };
}
