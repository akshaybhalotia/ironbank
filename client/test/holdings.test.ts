// Where long-term money sits: the checklist's examples (holdings, step 3 PR 5).
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {headHeld, into} from '../src/holdings.ts';

const dec = (given: number, movedIn = 0, movedOut = 0) => ({
  given,
  movedIn,
  movedOut,
});

test("December's money not moved yet: listed, and the gap says the same", () => {
  // Emergency fund: ₹40,000.00 in the Liquid fund, then December's ₹7,500.00.
  assert.deepEqual(
    headHeld(4750000, dec(750000), [{account: 'lf', n: 4000000}], 0),
    {held: 4000000, gap: 750000, toMove: 750000}
  );
  // Moved: off the list, and it matches.
  assert.deepEqual(
    headHeld(4750000, dec(750000), [{account: 'lf', n: 4750000}], 750000),
    {held: 4750000, gap: 0, toMove: 0}
  );
});

test('a move into the head this month is listed with its money (5a)', () => {
  // Laptop: ₹14,000.00 in Savings; December's ₹2,000.00 and ₹5,000.00 moved in from what's not yet given.
  assert.equal(
    headHeld(2100000, dec(200000, 500000), [{account: 'sav', n: 1400000}], 0)
      .toMove,
    700000
  );
  assert.equal(
    headHeld(
      2100000,
      dec(200000, 500000),
      [{account: 'sav', n: 1800000}],
      400000
    ).toMove,
    300000,
    'part moved'
  );
});

test("an earlier month's gap stays out of this month's list", () => {
  // November's ₹7,500.00 was never moved: the gap is two months', the list only December's.
  const x = headHeld(4750000, dec(750000), [{account: 'lf', n: 3250000}], 0);
  assert.equal(x.gap, 1500000);
  assert.equal(x.toMove, 750000);
});

test("accounts holding more than it's saved: nothing to move (3b)", () => {
  // The laptop on the card: ₹2,000.00 saved, ₹72,000.00 still in the Laptop deposit.
  assert.deepEqual(
    headHeld(200000, dec(200000), [{account: 'ld', n: 7200000}], 0),
    {held: 7200000, gap: -7000000, toMove: 0}
  );
});

test('a head that owes an account is paid back from its next months (13b)', () => {
  // ₹20,000.00 from the Laptop deposit, which held ₹14,000.00: Laptop is ₹6,000.00 over and owes it ₹6,000.00.
  assert.deepEqual(headHeld(-600000, null, [{account: 'ld', n: -600000}], 0), {
    held: -600000,
    gap: 0,
    toMove: 0,
  });
  // January's ₹2,000.00 repays Laptop's deficit, and is listed to go back into the Laptop deposit.
  assert.deepEqual(
    headHeld(-400000, dec(200000), [{account: 'ld', n: -600000}], 0),
    {held: -600000, gap: 200000, toMove: 200000}
  );
});

test("where its money goes: an account it owes, the last transfer's, the one holding most, else asked (6a)", () => {
  const rows = [
    {account: 'sav', n: 750000},
    {account: 'lf', n: 4000000},
  ];
  assert.equal(into(rows, 'sav'), 'sav');
  assert.equal(into(rows, null), 'lf');
  assert.equal(into([], null), null);
  assert.equal(
    into(
      [
        {account: 'ld', n: -600000},
        {account: 'sav', n: 100},
      ],
      'sav'
    ),
    'ld',
    'back into an account it owes (13b)'
  );
});
