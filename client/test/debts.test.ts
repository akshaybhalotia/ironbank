// The tests of the debts between members (src/debts.ts): the net amounts, the
// settlings and the even splits.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {
  allSquare,
  evenly,
  netDebts,
  type DebtRec,
  type SettleRec,
} from '../src/debts.ts';

let seq = 0;
/**
 * Make a debt. Each debt or settling gets the next seq, as in the Log.
 *
 * @param id - The ID of the debt.
 * @param paidBy - The member who paid.
 * @param paidFor - The member who owes the amount.
 * @param amount - The amount, in minor units.
 * @param date - The date of the debt.
 * @param currency - The currency.
 * @returns The debt.
 */
const debt = (
  id: string,
  paidBy: string,
  paidFor: string,
  amount: number,
  date: string,
  currency = 'INR'
): DebtRec => ({
  id,
  paid_by: paidBy,
  paid_for: paidFor,
  amount,
  currency,
  date,
  seq: ++seq,
});
/**
 * Make a settling. Each debt or settling gets the next seq, as in the Log.
 *
 * @param id - The ID of the settling.
 * @param paidBy - The member who pays back.
 * @param paidTo - The member who gets the money.
 * @param amount - The amount, in minor units.
 * @param date - The date of the settling.
 * @param currency - The currency.
 * @returns The settling.
 */
const settle = (
  id: string,
  paidBy: string,
  paidTo: string,
  amount: number,
  date: string,
  currency = 'INR'
): SettleRec => ({
  id,
  paid_by: paidBy,
  paid_to: paidTo,
  amount,
  currency,
  date,
  seq: ++seq,
});

test('debts net per pair, oldest first; a part-payment settles the oldest and leaves the rest open (3a)', () => {
  const [p] = netDebts(
    [
      debt('d1', 'P', 'Y', 50000, '2026-11-28'),
      debt('d2', 'P', 'Y', 75000, '2026-12-03'),
    ],
    [settle('s1', 'Y', 'P', 60000, '2026-12-05')]
  );
  assert.deepEqual([p.owes, p.to, p.amount], ['Y', 'P', 65000]);
  assert.deepEqual(
    [...p.left],
    [
      ['d1', 0],
      ['d2', 65000],
    ],
    'the first settled, part of the second left'
  );
  assert.equal(allSquare([p]), false);
});

test('debts both ways offset each other, and settling it all is All square', () => {
  const pairs = netDebts(
    [
      debt('d1', 'P', 'Y', 50000, '2026-11-28'),
      debt('d2', 'Y', 'P', 20000, '2026-11-30'),
    ],
    []
  );
  assert.deepEqual(
    [pairs[0].owes, pairs[0].amount, [...pairs[0].left]],
    [
      'Y',
      30000,
      [
        ['d1', 30000],
        ['d2', 0],
      ],
    ]
  );
  const done = netDebts(
    [
      debt('d1', 'P', 'Y', 50000, '2026-11-28'),
      debt('d2', 'Y', 'P', 20000, '2026-11-30'),
    ],
    [settle('s', 'Y', 'P', 30000, '2026-12-01')]
  );
  assert.deepEqual(
    [done[0].owes, done[0].amount, [...done[0].left]],
    [
      null,
      0,
      [
        ['d1', 0],
        ['d2', 0],
      ],
    ]
  );
  assert.equal(allSquare(done), true);
  assert.equal(allSquare([]), false, "nothing owed yet isn't All square");
});

test('paying too much leaves the other one owing; currencies and pairs net on their own', () => {
  const pairs = netDebts(
    [
      debt('d1', 'P', 'Y', 10000, '2026-12-01'),
      debt('d2', 'P', 'Y', 500, '2026-12-01', 'USD'),
      debt('d3', 'H', 'Y', 700, '2026-12-01'),
    ],
    [settle('s', 'Y', 'P', 15000, '2026-12-02')]
  );
  assert.deepEqual(
    pairs.map(p => [p.a, p.b, p.currency, p.owes, p.amount]),
    [
      ['H', 'Y', 'INR', 'Y', 700],
      ['P', 'Y', 'INR', 'P', 5000],
      ['P', 'Y', 'USD', 'Y', 500],
    ]
  );
});

test("the same day goes in log order, whatever order they're listed in", () => {
  const s = settle('s', 'Y', 'P', 100, '2026-12-01');
  // Recorded after the settling, on the same day.
  const d = debt('d', 'P', 'Y', 100, '2026-12-01');
  const [p] = netDebts([d], [s]);
  assert.deepEqual(
    [p.owes, p.amount, p.left.get('d')],
    [null, 0, 0],
    'the earlier payment covers it'
  );
});

test('an even split gives the extra units to the first named (6a)', () => {
  assert.deepEqual(evenly(10000, 3), [3334, 3333, 3333]);
  assert.deepEqual(evenly(10002, 3), [3334, 3334, 3334]);
  assert.deepEqual(evenly(150000, 2), [75000, 75000]);
});

test('what a member is told about a debt or settling that names them (9a)', async () => {
  const {debtText} = await import('../src/alerts.ts');
  const base = {by: 'Partner', amount: '₹750.00', other: 'Partner'};
  assert.equal(
    debtText({...base, type: 'debt', action: 'create', you: 'owe'}),
    'Partner paid ₹750.00 for you'
  );
  assert.equal(
    debtText({...base, type: 'debt', action: 'create', you: 'paid'}),
    'Partner recorded that you paid ₹750.00 for them'
  );
  assert.equal(
    debtText({
      ...base,
      by: 'Housemate',
      type: 'debt',
      action: 'create',
      you: 'paid',
    }),
    'Housemate recorded that you paid ₹750.00 for Partner'
  );
  assert.equal(
    debtText({...base, type: 'settle', action: 'create', you: 'owe'}),
    'Partner settled ₹750.00 with you'
  );
  assert.equal(
    debtText({...base, type: 'debt', action: 'delete', you: 'owe'}),
    'Partner deleted a debt of ₹750.00 between you and Partner'
  );
  assert.equal(
    debtText({...base, type: 'settle', action: 'update', you: 'paid'}),
    'Partner changed a settling of ₹750.00 between you and Partner'
  );
});
