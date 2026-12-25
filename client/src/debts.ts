// The debts between members (build.md, Step 4, Debts). The device calculates
// the net amount for each pair of members and each currency. It never writes
// the result.
// - In a debt, paid_for owes paid_by.
// - In a settling, paid_by pays paid_to back.
// The code takes each debt and settling with the oldest first (by date, then by
// the order in the Log). Each one first clears the amounts that are still open
// in the opposite direction, with the oldest first. The remainder stays open.
// When no amount of a debt remains, the debt is settled.

export interface DebtRec {
  id: string;
  paid_by: string;
  paid_for: string;
  amount: number;
  currency: string;
  date: string;
  seq: number;
}
export interface SettleRec {
  id: string;
  paid_by: string;
  paid_to: string;
  amount: number;
  currency: string;
  date: string;
  seq: number;
}
export interface Open {
  id: string;
  owes: string;
  to: string;
  left: number;
}
export interface Pair<
  D extends DebtRec = DebtRec,
  S extends SettleRec = SettleRec,
> {
  a: string;
  b: string;
  currency: string; // a < b
  owes: string | null;
  to: string | null;
  // The amount after all debts and settlings. When the pair is square, owes and
  // to are null and this is 0.
  amount: number;
  left: Map<string, number>; // the open amount of each debt (0: settled)
  debts: D[];
  settles: S[]; // the oldest first
}

/**
 * Compare two records by date, then by the order in the Log.
 *
 * @param x - The first record.
 * @param y - The second record.
 * @returns A negative number if x comes first, a positive number if y comes
 *   first, or 0.
 */
const order = (
  x: {date: string; seq: number},
  y: {date: string; seq: number}
) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.seq - y.seq);

/**
 * Calculate the net debt for each pair of members and each currency.
 *
 * @param debts - The debts.
 * @param settles - The settlings.
 * @returns The pairs, in the order of their members and currency.
 */
export function netDebts<D extends DebtRec, S extends SettleRec>(
  debts: D[],
  settles: S[]
): Array<Pair<D, S>> {
  const pairs = new Map<string, Pair<D, S>>();
  /**
   * Get the pair of two members in a currency, and make it if it is new.
   *
   * @param p - One member.
   * @param q - The other member.
   * @param currency - The currency.
   * @returns The pair.
   */
  const pairOf = (p: string, q: string, currency: string): Pair<D, S> => {
    const [a, b] = p < q ? [p, q] : [q, p];
    const key = `${a}:${b}:${currency}`;
    let x = pairs.get(key);
    if (!x)
      pairs.set(
        key,
        (x = {
          a,
          b,
          currency,
          owes: null,
          to: null,
          amount: 0,
          left: new Map(),
          debts: [],
          settles: [],
        })
      );
    return x;
  };
  type Ev = {
    date: string;
    seq: number;
    id: string;
    owes: string;
    to: string;
    amount: number;
    debt: boolean;
  };
  const evs = new Map<Pair<D, S>, Ev[]>();
  /**
   * Add an event to the list of a pair.
   *
   * This does not copy the list for each event (review C.4.14).
   *
   * @param p - The pair.
   * @param e - The event.
   * @returns The new length of the list.
   */
  const add = (p: Pair<D, S>, e: Ev) =>
    (evs.get(p) ?? evs.set(p, []).get(p)!).push(e);
  for (const d of debts) {
    const p = pairOf(d.paid_by, d.paid_for, d.currency);
    p.debts.push(d);
    add(p, {
      date: d.date,
      seq: d.seq,
      id: d.id,
      owes: d.paid_for,
      to: d.paid_by,
      amount: d.amount,
      debt: true,
    });
  }
  for (const s of settles) {
    // A payment back is the same as a debt where the person who got the money
    // now owes the payer that amount.
    const p = pairOf(s.paid_by, s.paid_to, s.currency);
    p.settles.push(s);
    add(p, {
      date: s.date,
      seq: s.seq,
      id: s.id,
      owes: s.paid_to,
      to: s.paid_by,
      amount: s.amount,
      debt: false,
    });
  }
  for (const [p, list] of evs) {
    p.debts.sort(order);
    p.settles.sort(order);
    const open: Open[] = [];
    for (const e of list.toSorted(order)) {
      let rest = e.amount;
      for (const o of open) {
        // What the other member still owes this member, with the oldest first.
        if (!rest) break;
        if (o.owes !== e.to || !o.left) continue;
        const n = Math.min(o.left, rest);
        o.left -= n;
        rest -= n;
        if (p.left.has(o.id)) p.left.set(o.id, o.left);
      }
      if (e.debt) p.left.set(e.id, rest);
      if (rest) open.push({id: e.id, owes: e.owes, to: e.to, left: rest});
    }
    // All of these are in one direction, because each new one first clears the
    // opposite direction.
    const still = open.filter(o => o.left > 0);
    p.amount = still.reduce((n, o) => n + o.left, 0);
    if (p.amount) [p.owes, p.to] = [still[0].owes, still[0].to];
  }
  return [...pairs.values()].toSorted((x, y) =>
    x.a + x.b + x.currency < y.a + y.b + y.currency ? -1 : 1
  );
}

/**
 * Tell if all members are square ("All square").
 *
 * @param pairs - The pairs.
 * @returns True if there is one or more debts and each pair is at zero.
 */
export const allSquare = (pairs: Pair[]): boolean =>
  pairs.some(p => p.debts.length) && pairs.every(p => !p.amount);

/**
 * Divide an amount into equal parts.
 *
 * Each of the first parts gets one of the extra smallest units. These parts are
 * for the members that come first in the list (answer 6a).
 *
 * @param total - The amount, in the smallest unit.
 * @param n - The number of parts.
 * @returns The parts.
 */
export function evenly(total: number, n: number): number[] {
  const each = Math.floor(total / n);
  return Array.from(
    {length: n},
    (slot, i) => each + (i < total - each * n ? 1 : 0)
  );
}
