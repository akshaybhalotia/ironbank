// Home and its members (build.md, Home's ratio, Your Home head, Home's income check): who's expected to hand over what,
// month by month. Pure: the engine reads the household and passes plain values in. Members are user ids in hex.

import {monthName, monthStart, nextStart, type Day} from './months.ts';
import {SHARES} from './limits.ts';

export interface Part {
  member: string;
  part: number;
} // hundredths of a percent; a list adds up to 10,000
export interface Ratio {
  from: string;
  shares: Part[];
}
export interface ShareHead {
  name: string;
  currency: string;
  shares?: Part[]; // its own, when it was added with them
  reshared?: Ratio[]; // its own, from later days
  months: Array<{start: string; given: number}>; // what it gets each month (headMonths), in its own currency
  inMain?: (n: number) => number; // its amount in the main currency, when its own differs (none: not counted in the main currency)
}

// The parts that apply in the month starting `start`: a ratio set during a month, or before it, applies to it (the first one
// to every month before it too, since heads come after it). A head's own shares come first. With no ratio at all, the only
// member has the lot (build.md, Months: with one member a household may have no ratio).
export function partsFor(
  h: ShareHead,
  ratio: Ratio[],
  start: string,
  day: Day,
  only: string | null
): Part[] {
  const end = nextStart(start, day);
  const latest = (list: Ratio[]) => list.findLast(x => x.from < end) ?? list[0];
  if (h.reshared?.length && h.reshared[0].from < end)
    return latest(h.reshared).shares;
  if (h.shares?.length) return h.shares;
  if (ratio.length) return latest(ratio).shares;
  return only ? [{member: only, part: SHARES}] : [];
}

// An amount split by parts, adding up to it exactly: each gets the whole units its part gives, and what's left goes one
// unit at a time to the largest remainders, the earlier listed first on a tie.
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

// Each member's share of the household's budget heads, by month and currency, oldest first, with each head's part.
// main: the share in the main currency (a head in another currency at the rate its two amounts give).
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

// Home's income check, per member (build.md, Home's income check; answers 7b, 7d and 12): what they're expected to hand over
// this month, what they've handed over, and the running total since their share started, in the main currency.
// handed: money a member handed to the household (above zero) or got back from it, on its date, in the main currency.
export interface Handing {
  member: string;
  share: number;
  handed: number;
  carried: number;
  toGo: number;
}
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
  ]; // then anyone who's left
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
