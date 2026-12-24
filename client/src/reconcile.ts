// Reconciling (build.md, Step 2): how far the bank and ironbank are apart, and the likely cause when they are.
// Amounts are in the account's smallest unit, signed as held; an entry's `moved` is what it adds to the account.

export type Tickable = {
  id: string;
  moved: number;
  date: string;
  ticked: boolean;
};
export type Cause = {
  kind: 'after' | 'exact' | 'untick' | 'half' | 'duplicate';
  entry: Tickable;
};

// What the bank says, less the base and everything ticked: zero when they agree.
export const apart = (
  bank: number,
  base: number,
  entries: Tickable[]
): number =>
  bank -
  base -
  entries.filter(e => e.ticked).reduce((sum, e) => sum + e.moved, 0);

// One likely cause, the most particular first:
//  after: an unticked entry dated after the statement for exactly the difference (its date may be wrong);
//  duplicate: a ticked entry for the difference the other way, with a twin on the same day (entered twice);
//  exact: an unticked entry for exactly the difference (the bank may show it); untick: a ticked one the other way;
//  half: a ticked entry for half the difference, the other way round (money in entered as out, or out as in).
export function likelyCause(
  diff: number,
  entries: Tickable[],
  statement: string
): Cause | null {
  if (diff === 0) return null;
  const pick = (
    kind: Cause['kind'],
    test: (e: Tickable) => boolean
  ): Cause | null => {
    const entry = entries.find(test);
    return entry ? {kind, entry} : null;
  };
  return (
    pick('after', e => !e.ticked && e.date > statement && e.moved === diff) ??
    pick(
      'duplicate',
      e =>
        e.ticked &&
        e.moved === -diff &&
        entries.some(
          o => o !== e && o.ticked && o.moved === e.moved && o.date === e.date
        )
    ) ??
    pick('exact', e => !e.ticked && e.date <= statement && e.moved === diff) ??
    pick('untick', e => e.ticked && e.moved === -diff) ??
    (diff % 2 === 0
      ? pick('half', e => e.ticked && e.moved * 2 === -diff)
      : null)
  );
}
