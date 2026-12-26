// The functions that reconcile an account (build.md, Step 2). They find how far
// apart the bank and tallybound are. They also find the likely cause when the two
// do not agree. Amounts are in the smallest unit of the account, with the sign
// that the account holds them with. The `moved` of an entry is what it adds to
// the account.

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

/**
 * Calculate how far apart the bank and tallybound are.
 *
 * @param bank - The amount that the bank shows.
 * @param base - The base amount.
 * @param entries - The entries. Only the ticked entries count.
 * @returns The amount of the bank, minus the base and all ticked entries. This
 *   is zero when the bank and tallybound agree.
 */
export const apart = (
  bank: number,
  base: number,
  entries: Tickable[]
): number =>
  bank -
  base -
  entries.filter(e => e.ticked).reduce((sum, e) => sum + e.moved, 0);

/**
 * Find one likely cause for a difference. The most specific cause comes first.
 *
 * - after: An unticked entry has a date after the statement and an amount that
 *   is exactly the difference. Its date can be wrong.
 * - duplicate: A ticked entry has the difference with the opposite sign. A
 *   ticked twin with the same amount and day is also in the list. Thus, someone
 *   wrote the entry two times.
 * - exact: An unticked entry has exactly the difference. The bank can show it.
 * - untick: A ticked entry has the difference with the opposite sign.
 * - half: A ticked entry has half of the difference, with the opposite sign.
 *   Thus, money in was written as money out, or money out as money in.
 *
 * @param diff - The difference, from `apart`.
 * @param entries - The entries.
 * @param statement - The date of the statement.
 * @returns The cause and its entry, or null if the difference is zero or if no
 *   cause agrees.
 */
export function likelyCause(
  diff: number,
  entries: Tickable[],
  statement: string
): Cause | null {
  if (diff === 0) return null;
  /**
   * Find the first entry that passes a test, as a cause of one kind.
   *
   * @param kind - The kind of cause.
   * @param test - The test for an entry.
   * @returns The cause, or null if no entry passes.
   */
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
