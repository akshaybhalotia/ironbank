// The tests of where long-term money is (src/holdings.ts). The tests use the
// examples of the checklist (holdings, step 3 PR 5).
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {headHeld, into} from '../src/holdings.ts';

/**
 * Make December, the month of a head.
 *
 * @param given - What the head got in the month.
 * @param movedIn - The money that moved into the head in the month.
 * @param movedOut - The money that moved out of the head in the month.
 * @returns The month.
 */
const dec = (given: number, movedIn = 0, movedOut = 0) => ({
  given,
  movedIn,
  movedOut,
});

test("December's money not moved yet: listed, and the gap says the same", () => {
  // Emergency fund has ₹40,000.00 in the Liquid fund. Then it gets December's
  // ₹7,500.00.
  assert.deepEqual(
    headHeld(4750000, dec(750000), [{account: 'lf', n: 4000000}], 0),
    {held: 4000000, gap: 750000, toMove: 750000}
  );
  // After the move, the head is not on the list, and the amounts agree.
  assert.deepEqual(
    headHeld(4750000, dec(750000), [{account: 'lf', n: 4750000}], 750000),
    {held: 4750000, gap: 0, toMove: 0}
  );
});

test('a move into the head this month is listed with its money (5a)', () => {
  // Laptop has ₹14,000.00 in Savings. It gets December's ₹2,000.00. Also,
  // ₹5,000.00 moved in from the money that is not given yet.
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
  // November's ₹7,500.00 did not move. Thus the gap is the amount of two
  // months, but the list shows only the amount of December.
  const x = headHeld(4750000, dec(750000), [{account: 'lf', n: 3250000}], 0);
  assert.equal(x.gap, 1500000);
  assert.equal(x.toMove, 750000);
});

test("accounts holding more than it's saved: nothing to move (3b)", () => {
  // The laptop is on the card. The head saved ₹2,000.00, and ₹72,000.00 is
  // still in the Laptop deposit.
  assert.deepEqual(
    headHeld(200000, dec(200000), [{account: 'ld', n: 7200000}], 0),
    {held: 7200000, gap: -7000000, toMove: 0}
  );
});

test('a head that owes an account is paid back from its next months (13b)', () => {
  // ₹20,000.00 came from the Laptop deposit, which held ₹14,000.00. Thus
  // Laptop is ₹6,000.00 over, and owes ₹6,000.00 to the deposit.
  assert.deepEqual(headHeld(-600000, null, [{account: 'ld', n: -600000}], 0), {
    held: -600000,
    gap: 0,
    toMove: 0,
  });
  // January's ₹2,000.00 pays back the deficit of Laptop. The list shows that
  // this money goes back into the Laptop deposit.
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
