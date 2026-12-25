// The tests of analytics (step 6). Part 1 tests the ranges of months and the
// sums that the views show. Part 2 tests tags and pivots.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {isTag, normTag, splitTags} from '../src/content.ts';
import {
  longTerm,
  monthsIn,
  resolveRange,
  totals,
  yearsOf,
  type Cell,
  colOf,
  pick,
  pivotTables,
  ROWS,
  type Fact,
} from '../src/analytics.ts';

/**
 * Make a cell of a head for one month.
 *
 * A value that the test does not give is 0, false or null.
 *
 * @param x - The values that the test gives.
 * @returns The cell.
 */
const cell = (x: Partial<Cell>): Cell => ({
  given: 0,
  got: 0,
  spent: 0,
  left: 0,
  carried: 0,
  paused: false,
  waiting: false,
  planned: null,
  ...x,
});

test('ranges: presets move on with the month; a picked one stands', () => {
  assert.deepEqual(resolveRange(null, '2027-01'), {
    key: '12',
    from: '2026-02',
    to: '2027-01',
  });
  assert.deepEqual(resolveRange('6', '2027-01'), {
    key: '6',
    from: '2026-08',
    to: '2027-01',
  });
  assert.deepEqual(resolveRange('year', '2027-03'), {
    key: 'year',
    from: '2027-01',
    to: '2027-03',
  });
  assert.deepEqual(resolveRange('lastyear', '2027-03'), {
    key: 'lastyear',
    from: '2026-01',
    to: '2026-12',
  });
  assert.deepEqual(resolveRange('2025-04..2026-03', '2027-01'), {
    key: '2025-04..2026-03',
    from: '2025-04',
    to: '2026-03',
  });
  assert.equal(
    resolveRange('2026-05..2026-01', '2027-01').key,
    '12',
    'backwards: the default'
  );
  assert.equal(
    resolveRange('2010-01..2026-01', '2027-01').key,
    '12',
    'more than ten years: the default'
  );
  assert.deepEqual(monthsIn('2026-11', '2027-02'), [
    '2026-11',
    '2026-12',
    '2027-01',
    '2027-02',
  ]);
  assert.deepEqual(yearsOf(['2026-11', '2026-12', '2027-01']), [
    '2026',
    '2027',
  ]);
});

test('totals: over and under counts monthly heads and your share of Home; long-term heads only in got and spent', () => {
  const rows = [
    {
      kind: 'monthly',
      cells: [
        cell({got: 1200000, spent: 1300000}),
        cell({got: 1200000, spent: 900000}),
      ],
    },
    {kind: 'home', cells: [cell({got: 500000, spent: 500000}), null]},
    {
      kind: 'yearly',
      cells: [cell({got: 1000000, spent: 6400000}), cell({got: 1000000})],
    },
  ];
  const t = totals(rows, 2, false);
  assert.deepEqual(
    t.map(x => [x.got, x.spent, x.under]),
    [
      [2700000, 8200000, -100000],
      [2200000, 900000, 300000],
    ]
  );
});

test('totals in the main currency: a head without a main amount is left out and counted, and so are entries', () => {
  const rows = [
    {
      kind: 'monthly',
      cells: [cell({got: 10000, spent: 5000})],
      main: [{got: 830000, spent: 420000, missing: 1}],
    },
    {
      kind: 'monthly',
      cells: [cell({got: 10000})],
      main: [{got: null, spent: 0, missing: 0}],
    },
  ];
  const [t] = totals(rows, 1, true);
  assert.deepEqual(
    [t.got, t.spent, t.under, t.missing],
    [830000, 420000, 410000, 2]
  );
});

test('a long-term head over a range: behind its plan only where it got less than planned', () => {
  const x = longTerm([
    cell({given: 1000000, got: 1000000, planned: 1000000, left: 1000000}),
    cell({given: 0, got: 0, paused: true, planned: 1000000, left: 1000000}),
    cell({
      given: 1000000,
      got: 800000,
      spent: 300000,
      planned: 1000000,
      left: 1500000,
    }),
    null,
  ]);
  assert.deepEqual(
    x,
    {
      got: 1800000,
      spent: 300000,
      left: 1500000,
      behind: 1000000,
      waiting: false,
    },
    "a move out isn't falling behind"
  );
  assert.equal(longTerm([cell({waiting: true})]).waiting, true);
});

// --- step 6, part 2 ------------------------------------------------------

test('a tag as typed: lower case, spaces as hyphens, marks dropped, 50 characters at most (1a, 12b)', () => {
  assert.equal(normTag('Diwali'), 'diwali');
  assert.equal(normTag('  Monthly shop '), 'monthly-shop');
  assert.equal(normTag('#guests!'), 'guests');
  assert.equal(normTag('a -- b'), 'a-b');
  assert.equal(normTag('दिवाली'), 'दिवाली');
  assert.equal(normTag('!!!'), '');
  assert.equal(normTag('x'.repeat(60)), 'x'.repeat(50));
  assert.equal(
    normTag(`${'x'.repeat(49)} y`),
    'x'.repeat(49),
    'never ending on a hyphen'
  );
  assert.deepEqual(splitTags('Food; Guests,food , #diwali #gift'), [
    'food',
    'guests',
    'diwali',
    'gift',
  ]);
  assert.deepEqual(splitTags(''), []);
});

test("a pivot's columns: months, quarters, years or one", () => {
  assert.deepEqual(
    ['2026-01', '2026-03', '2026-04', '2026-12'].map(m => colOf(m, 'quarter')),
    ['2026-Q1', '2026-Q1', '2026-Q2', '2026-Q4']
  );
  assert.equal(colOf('2026-07', 'year'), '2026');
  assert.equal(colOf('2026-07', 'month'), '2026-07');
  assert.equal(colOf('2026-07', 'none'), 'all');
  assert.equal(pick(ROWS, 'tag'), 'tag');
  assert.equal(pick(ROWS, 'nonsense'), 'group', "the first when it's not one");
});

test("a pivot's sums: an entry under two tags counts under each and once in the totals, by currency (6a)", () => {
  const facts: Fact[] = [
    {rows: ['guests', 'diwali'], col: '2026-Q4', currency: 'INR', n: 480000},
    {rows: ['guests'], col: '2026-Q1', currency: 'INR', n: 210000},
    {rows: [''], col: '2026-Q1', currency: 'INR', n: 100000},
    {rows: ['travel'], col: '2026-Q1', currency: 'USD', n: 4200},
  ];
  const [inr, usd] = pivotTables(facts, [
    '2026-Q1',
    '2026-Q2',
    '2026-Q3',
    '2026-Q4',
  ]);
  assert.equal(inr.currency, 'INR');
  /**
   * Find a row of the INR table by its tag.
   *
   * @param k - The tag.
   * @returns The row.
   */
  const row = (k: string) => inr.rows.find(r => r.key === k)!;
  assert.deepEqual(row('guests').cells, [210000, null, null, 480000]);
  assert.equal(row('guests').total, 690000);
  assert.deepEqual(row('diwali').cells, [null, null, null, 480000]);
  assert.deepEqual(
    inr.foot.cells,
    [310000, null, null, 480000],
    'the two-tag spend once'
  );
  assert.equal(inr.foot.total, 790000);
  assert.deepEqual([usd.currency, usd.foot.total], ['USD', 4200]);
  assert.deepEqual(
    pivotTables(facts, ['2027-Q1']),
    [],
    'nothing in the columns asked'
  );
});

test("a pivot's left: each head's latest month in the column, summed over heads", () => {
  const facts: Fact[] = [
    {
      rows: ['food'],
      col: '2026',
      currency: 'INR',
      n: 1000,
      src: 'groceries',
      month: '2026-01',
    },
    {
      rows: ['food'],
      col: '2026',
      currency: 'INR',
      n: 3000,
      src: 'groceries',
      month: '2026-02',
    },
    {
      rows: ['food'],
      col: '2026',
      currency: 'INR',
      n: 500,
      src: 'veg',
      month: '2026-01',
    },
  ];
  const [t] = pivotTables(facts, ['2026'], true);
  assert.equal(t.rows[0].total, 3500);
  assert.equal(t.foot.total, 3500);
});

test("a typed tag, once normalised, always passes the content rules' own test (review C.2.9)", () => {
  for (const x of [
    'Diwali',
    '  a__b  ',
    '#x!',
    'दिवाली पूजा',
    'e\u0301t\u00e9',
    'Ünïcode-Tag',
    '1-2--3',
    'x'.repeat(49) + ' y',
    '日本 語',
    '-a-',
    'A😀B',
  ]) {
    const t = normTag(x);
    assert.ok(t === '' || isTag(t), `${x} → ${t}`);
  }
});
