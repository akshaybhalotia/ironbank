// The tests of the calculations that reconcile an account: the difference from
// the bank, and the likely cause.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {apart, likelyCause, type Tickable} from '../src/reconcile.ts';

/**
 * Make an entry that the user can tick.
 *
 * @param id - The ID of the entry.
 * @param moved - The amount that the entry moved (negative for money out).
 * @param date - The date of the entry.
 * @param ticked - True if the entry is ticked.
 * @returns The entry.
 */
const e = (
  id: string,
  moved: number,
  date: string,
  ticked = true
): Tickable => ({id, moved, date, ticked});

test("apart: the bank, less the base and what's ticked", () => {
  const entries = [
    e('salary', 8500000, '2026-12-09'),
    e('travel', -1670000, '2026-12-12'),
    e('cash', -150000, '2026-12-13', false),
  ];
  assert.equal(
    apart(19711200, 12000000, entries),
    19711200 - 12000000 - 8500000 + 1670000
  );
  assert.equal(apart(18830000, 12000000, entries), 0);
});

test('the likely cause, the most particular first', () => {
  // This is the agreed screen. All entries up to 12 Dec are ticked. The
  // difference is still ₹1,500.00. A transfer of ₹1,500.00 out has the date 13
  // Dec.
  const drawn = [
    e('salary', 8500000, '2026-12-09'),
    e('cash', -150000, '2026-12-13', false),
  ];
  assert.deepEqual(likelyCause(-150000, drawn, '2026-12-12'), {
    kind: 'after',
    entry: drawn[1],
  });
  assert.deepEqual(
    likelyCause(
      -150000,
      [e('cash', -150000, '2026-12-11', false)],
      '2026-12-12'
    )?.kind,
    'exact'
  );
  assert.deepEqual(
    likelyCause(150000, [e('cash', -150000, '2026-12-11')], '2026-12-12')?.kind,
    'untick',
    "ticked, but the bank doesn't show it"
  );
  assert.deepEqual(
    likelyCause(-300000, [e('refund', 150000, '2026-12-11')], '2026-12-12')
      ?.kind,
    'half',
    'money in that was out'
  );
  const twice = [e('a', -50000, '2026-12-10'), e('b', -50000, '2026-12-10')];
  assert.deepEqual(likelyCause(50000, twice, '2026-12-12')?.kind, 'duplicate');
  assert.equal(likelyCause(0, drawn, '2026-12-12'), null, 'nothing apart');
  assert.equal(
    likelyCause(-12345, drawn, '2026-12-12'),
    null,
    'nothing matches'
  );
  assert.equal(
    likelyCause(-3, [e('x', 1, '2026-12-11')], '2026-12-12'),
    null,
    'an odd difference has no half'
  );
});
