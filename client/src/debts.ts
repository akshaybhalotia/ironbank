// Debts between members (build.md, Step 4, Debts): netted per pair and currency, worked out on the device, never written.
// A debt is paid_for owing paid_by; a settling is paid_by paying paid_to back. Each, oldest first (date, then log order),
// first clears what's still open the other way, oldest first; the rest stays open. A debt nothing is left of is settled.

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
  amount: number; // after everything; null and 0 when square
  left: Map<string, number>; // what's still open of each debt (0: settled)
  debts: D[];
  settles: S[]; // oldest first
}

const order = (
  x: {date: string; seq: number},
  y: {date: string; seq: number}
) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.seq - y.seq);

export function netDebts<D extends DebtRec, S extends SettleRec>(
  debts: D[],
  settles: S[]
): Array<Pair<D, S>> {
  const pairs = new Map<string, Pair<D, S>>();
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
  const add = (p: Pair<D, S>, e: Ev) =>
    (evs.get(p) ?? evs.set(p, []).get(p)!).push(e); // no copy per add (review C.4.14)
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
    // paying back: as if the one paid now owed the payer that much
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
        // what the other one still owes this one, oldest first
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
    const still = open.filter(o => o.left > 0); // all one way, since each new one clears the other way first
    p.amount = still.reduce((n, o) => n + o.left, 0);
    if (p.amount) [p.owes, p.to] = [still[0].owes, still[0].to];
  }
  return [...pairs.values()].toSorted((x, y) =>
    x.a + x.b + x.currency < y.a + y.b + y.currency ? -1 : 1
  );
}

// Every pair at zero, once there's been a debt: All square.
export const allSquare = (pairs: Pair[]): boolean =>
  pairs.some(p => p.debts.length) && pairs.every(p => !p.amount);

// An amount split evenly: the extra smallest units one each to the first named (answer 6a).
export function evenly(total: number, n: number): number[] {
  const each = Math.floor(total / n);
  return Array.from(
    {length: n},
    (slot, i) => each + (i < total - each * n ? 1 : 0)
  );
}
