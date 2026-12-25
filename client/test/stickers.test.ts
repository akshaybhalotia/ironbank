// The tests of stickers, which the app calculates from the months of a head
// (headMonths) and the changes of a loan.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {headMonths, type Flow, type HeadDef} from '../src/months.ts';
import {
  cameInUnder,
  milestone,
  onTrack,
  paidOffOn,
  type StickerHead,
} from '../src/stickers.ts';

/**
 * Make a head for the stickers, with its months up to today.
 *
 * @param def - The definition of the head.
 * @param flows - The spends and the other flows of the head.
 * @param today - The date of today.
 * @param currency - The currency of the head.
 * @returns The head.
 */
const head = (
  def: HeadDef,
  flows: Flow[],
  today: string,
  currency = 'INR'
): StickerHead => ({
  kind: def.kind,
  currency,
  refill: def.refill,
  target: def.target,
  months: headMonths(def, flows, 1, today),
});
/**
 * Make the monthly Groceries head, which gets ₹8,000.00 each month.
 *
 * @param flows - The spends and the other flows of the head.
 * @param today - The date of today.
 * @param from - The first day of the head.
 * @returns The head.
 */
const groceries = (flows: Flow[], today: string, from = '2026-09-01') =>
  head({kind: 'monthly', amount: 800000, from}, flows, today);
/**
 * Make a spend.
 *
 * @param date - The date of the spend.
 * @param n - The amount, as a positive number.
 * @returns The flow, with a negative amount.
 */
const spend = (date: string, n: number): Flow => ({date, type: 'spend', n: -n});

test("On track: this month's spending at or below the pace, in each currency; never on the 1st", () => {
  const today = '2026-12-16';
  const day = {n: 16, of: 31};
  assert.equal(
    onTrack([groceries([spend('2026-12-05', 400000)], today)], today, day),
    true,
    '₹4,000 of ₹8,000 by day 16'
  );
  assert.equal(
    onTrack([groceries([spend('2026-12-05', 450000)], today)], today, day),
    false
  );
  assert.equal(
    onTrack([groceries([], '2026-12-01')], '2026-12-01', {n: 1, of: 31}),
    false,
    "a month's first day"
  );
  const dollars = head(
    {kind: 'monthly', amount: 10000, from: '2026-09-01'},
    [spend('2026-12-02', 9000)],
    today,
    'USD'
  );
  assert.equal(
    onTrack([groceries([], today), dollars], today, day),
    false,
    'behind in dollars'
  );
  const travel = head(
    {kind: 'target', target: 12000000, by: '2027-12', from: '2026-09-01'},
    [spend('2026-12-02', 900000)],
    today
  );
  assert.equal(
    onTrack([groceries([], today), travel], today, day),
    true,
    "long-term heads don't count"
  );
  assert.equal(onTrack([travel], today, day), false, 'no monthly head');
});

test('Came in under, then 3, 6 or 12 months in a row; a month over starts again', () => {
  const today = '2026-12-10';
  assert.equal(
    cameInUnder(groceries([], today, '2026-11-01'), today),
    'came_in_under'
  );
  assert.equal(
    cameInUnder(
      groceries([spend('2026-11-03', 900000)], today, '2026-11-01'),
      today
    ),
    null,
    'over'
  );
  assert.equal(
    cameInUnder(groceries([], today), today),
    'under_3',
    'September to November'
  );
  assert.equal(
    cameInUnder(groceries([spend('2026-10-03', 900000)], today), today),
    'came_in_under',
    'October over'
  );
  assert.equal(
    cameInUnder(groceries([], today, '2026-06-01'), today),
    'under_6'
  );
  assert.equal(
    cameInUnder(groceries([], today, '2025-12-01'), today),
    'under_12'
  );
  assert.equal(
    cameInUnder(groceries([], today, '2026-12-01'), today),
    null,
    'no month ended yet'
  );
});

test("A target's marks, in the month it crossed them, by what's been put in", () => {
  const def: HeadDef = {
    kind: 'target',
    target: 1200000,
    by: '2027-03',
    from: '2026-10-01',
  }; // ₹2,000 a month for 6 months
  assert.equal(
    milestone(head(def, [], '2026-10-05'), '2026-10-05'),
    null,
    '₹2,000 of ₹12,000'
  );
  assert.equal(
    milestone(head(def, [], '2026-11-05'), '2026-11-05'),
    'quarter',
    '₹4,000 crosses ₹3,000'
  );
  assert.equal(milestone(head(def, [], '2026-12-05'), '2026-12-05'), 'halfway');
  assert.equal(
    milestone(head(def, [], '2027-01-05'), '2027-01-05'),
    null,
    '₹8,000: no mark crossed'
  );
  assert.equal(
    milestone(head(def, [], '2027-02-05'), '2027-02-05'),
    'three_quarters'
  );
  assert.equal(milestone(head(def, [], '2027-03-05'), '2027-03-05'), 'goal');
  assert.equal(
    milestone(
      head(
        {kind: 'yearly', amount: 1200000, from: '2026-10-01'},
        [],
        '2026-12-05'
      ),
      '2026-12-05'
    ),
    null,
    'targets only'
  );
});

test("A loan's paid off on the day what's owed reaches zero, and not while some is owed", () => {
  const emis = [
    {date: '2026-10-05', n: -40000},
    {date: '2026-11-05', n: -40000},
  ];
  assert.equal(paidOffOn(100000, emis), null);
  assert.equal(
    paidOffOn(100000, [...emis, {date: '2026-12-05', n: -20000}]),
    '2026-12-05'
  );
  assert.equal(
    paidOffOn(100000, [
      ...emis,
      {date: '2026-12-05', n: -20000},
      {date: '2026-12-20', n: 5000},
    ]),
    null,
    'borrowed again'
  );
  assert.equal(paidOffOn(0, []), null, 'nothing was ever owed');
});
