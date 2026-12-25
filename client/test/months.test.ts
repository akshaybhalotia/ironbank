// The tests of the months of a workspace: short months, February in leap
// years, and the end of the year.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {
  dayOf,
  headMonths,
  incomeMonths,
  lastWorking,
  monthName,
  monthStart,
  namedStart,
  nextStart,
  scheduleProblem,
  type Choice,
  type Schedule,
  type Flow,
  type HeadDef,
  type IncomeHead,
} from '../src/months.ts';

test('a month from the 1st is the calendar month', () => {
  assert.equal(monthStart('2026-12-16', 1), '2026-12-01');
  assert.equal(nextStart('2026-12-01', 1), '2027-01-01');
  // The agreed Budget shows "Day 16 of 31".
  assert.deepEqual(dayOf('2026-12-16', 1), {n: 16, of: 31});
});

test("a month from the 25th runs across the year's end", () => {
  assert.equal(monthStart('2027-01-09', 25), '2026-12-25');
  assert.equal(monthStart('2026-12-25', 25), '2026-12-25');
  assert.equal(monthStart('2026-12-24', 25), '2026-11-25');
  assert.equal(nextStart('2026-12-25', 25), '2027-01-25');
  assert.deepEqual(dayOf('2027-01-09', 25), {n: 16, of: 31});
});

test('a month without its day starts on its last', () => {
  assert.equal(monthStart('2027-02-28', 31), '2027-02-28');
  assert.equal(monthStart('2027-02-27', 31), '2027-01-31');
  assert.equal(nextStart('2027-01-31', 31), '2027-02-28');
  // The start goes back to the 31st when a month has it.
  assert.equal(nextStart('2027-02-28', 31), '2027-03-31');
  assert.deepEqual(dayOf('2027-02-27', 31), {n: 28, of: 28});
  assert.equal(monthStart('2027-04-30', 31), '2027-04-30');
  assert.equal(nextStart('2027-04-30', 31), '2027-05-31');
});

test('February in a leap year', () => {
  assert.equal(monthStart('2028-02-29', 30), '2028-02-29');
  assert.equal(monthStart('2028-02-28', 30), '2028-01-30');
  assert.deepEqual(dayOf('2028-02-28', 30), {n: 30, of: 30});
  assert.equal(monthStart('2027-03-01', 29), '2027-02-28'); // 2027 has no 29th.
  assert.equal(monthStart('2028-02-28', 29), '2028-01-29');
});

test("a month's name: the month it starts in from the 1st to the 15th, else the month it ends in", () => {
  assert.equal(monthName('2026-12-01', 1), '2026-12');
  assert.equal(monthName('2026-12-05', 5), '2026-12');
  assert.equal(monthName('2026-12-25', 25), '2027-01');
  assert.equal(namedStart('2027-11', 1), '2027-11-01');
  assert.equal(
    namedStart('2027-11', 25),
    '2027-10-25',
    'a target by November ends with the month named November: 24 Nov'
  );
  assert.equal(namedStart('2027-03', 31), '2027-02-28');
});

/**
 * Make a spend.
 *
 * @param date - The date of the spend.
 * @param n - The amount, as a positive number.
 * @returns The flow, with a negative amount.
 */
const spend = (date: string, n: number): Flow => ({date, type: 'spend', n: -n});
/**
 * Give the start, the money given, the money left and the state of each month.
 *
 * @param ms - The months.
 * @returns The four values of each month.
 */
const sum = (
  ms: Array<{start: string; given: number; left: number; state: string}>
) => ms.map(m => [m.start, m.given, m.left, m.state]);

test('a monthly head: a deficit is repaid first, and money left stays (the agreed Eating out)', () => {
  const h: HeadDef = {kind: 'monthly', amount: 3500, from: '2026-11-03'};
  const flows = [
    spend('2026-11-20', 3300),
    {date: '2026-12-04', type: 'move', n: 2000},
    spend('2026-12-10', 6500),
    {date: '2026-12-12', type: 'refund', n: 500},
  ];
  const ms = headMonths(h, flows, 1, '2027-01-05');
  assert.deepEqual(sum(ms), [
    ['2026-11-01', 3500, 200, 'saving'],
    ['2026-12-01', 3500, -300, 'saving'],
    ['2027-01-01', 3500, 3200, 'saving'],
  ]);
  assert.deepEqual(
    [ms[1].carried, ms[1].movedIn, ms[1].spent, ms[1].refunded],
    [200, 2000, 6500, 500]
  );
});

test('yearly and every few years, to the nearest minor unit; a head added mid-month gets the whole month', () => {
  assert.equal(
    headMonths(
      {kind: 'yearly', amount: 1800000, from: '2026-12-16'},
      [],
      1,
      '2026-12-16'
    )[0].given,
    150000
  );
  assert.equal(
    headMonths(
      {kind: 'yearly', amount: 1000000, from: '2026-12-16'},
      [],
      1,
      '2026-12-16'
    )[0].given,
    83333
  );
  assert.equal(
    headMonths(
      {kind: 'years', amount: 7200000, every: 3, from: '2026-12-16'},
      [],
      1,
      '2026-12-16'
    )[0].given,
    200000
  );
});

test("an entry before the head's first month counts in it; one dated ahead waits for its month's money", () => {
  const h: HeadDef = {kind: 'monthly', amount: 8000, from: '2026-12-16'};
  const ms = headMonths(
    h,
    [spend('2026-11-20', 500), spend('2027-01-03', 9000)],
    1,
    '2026-12-20'
  );
  assert.deepEqual(sum(ms), [
    ['2026-12-01', 8000, 7500, 'saving'],
    ['2027-01-01', 0, -1500, 'ahead'],
  ]);
  assert.deepEqual(
    sum(headMonths(h, [spend('2027-01-03', 9000)], 1, '2026-12-20', true)).at(
      -1
    ),
    ['2027-01-01', 8000, 7000, 'saving']
  );
});

/**
 * Make the holiday target: ₹1,200.00 by November 2027, from December 2026.
 *
 * @param refill - The `refill` field of the head.
 * @param choices - The answers given.
 * @returns The head.
 */
const holiday = (refill: boolean, choices: Choice[] = []): HeadDef => ({
  kind: 'target',
  target: 120000,
  by: '2027-11-30',
  from: '2026-12-01',
  refill,
  choices,
});

test('a target: what it needs over the months left, worked out again each month', () => {
  const flights = [spend('2027-01-10', 20000)];
  const again = headMonths(holiday(true), flights, 1, '2027-02-01');
  assert.deepEqual(
    again.map(m => m.given),
    [10000, 10000, 12000],
    "what's spent is saved again"
  );
  const kept = headMonths(holiday(false), flights, 1, '2027-02-01');
  assert.deepEqual(
    kept.map(m => m.given),
    [10000, 10000, 10000],
    "what's been put in counts"
  );
  assert.equal(kept[2].put, 30000);
  // A month starts on the 25th. Thus a target by November 2027 ends on 24 Nov,
  // at the end of the month with the name November.
  const late = headMonths(
    {...holiday(true), from: '2026-12-30'},
    [],
    25,
    '2026-12-30'
  );
  assert.deepEqual(
    [late[0].start, late[0].name, late[0].given],
    ['2026-12-25', '2027-01', 10910],
    '11 months: January to November'
  );
});

test('a target reached waits for a choice, and gets nothing until one comes', () => {
  const full = [{date: '2026-12-02', type: 'move', n: 120000}];
  const ms = headMonths(holiday(true), full, 1, '2027-01-05');
  assert.deepEqual(
    ms.map(m => [m.state, m.given, m.ask]),
    [
      ['saving', 10000, undefined],
      ['waiting', 0, 'reached'],
    ]
  );
  const paused = headMonths(
    holiday(true, [{month: '2027-01-01', choice: 'pause'}]),
    [...full, spend('2027-02-10', 40000)],
    1,
    '2027-03-02'
  );
  assert.deepEqual(
    paused.map(m => [m.state, m.given]),
    [
      ['saving', 10000],
      ['reached', 0],
      ['reached', 0],
      ['saving', 3334],
    ],
    'it fills back up after a spend'
  );
  const raised = headMonths(
    holiday(true, [
      {month: '2027-01-01', choice: 'raise', target: 150000, by: '2027-10-31'},
    ]),
    full,
    1,
    '2027-01-05'
  );
  assert.deepEqual(
    [raised[1].given, raised[1].target, raised[1].by],
    [2000, 150000, '2027-10']
  );
  const stopped = headMonths(
    holiday(true, [{month: '2027-01-01', choice: 'stop'}]),
    full,
    1,
    '2027-03-05'
  );
  assert.deepEqual(
    stopped.map(m => m.state),
    ['saving', 'stopped', 'stopped', 'stopped']
  );
});

/**
 * Make the holiday target, due by January 2027, with the answers given.
 *
 * @param choices - The answers given.
 * @returns The head.
 */
function dueInJanuary(choices: Choice[]): HeadDef {
  return {...holiday(true, choices), by: '2027-01-31'};
}

test('a target past its month short: the rest now, more time, or stop', () => {
  const gone = [spend('2027-01-20', 15000)];
  assert.deepEqual(
    headMonths(dueInJanuary([]), gone, 1, '2027-02-03').map(m => [
      m.given,
      m.state,
      m.ask,
    ]),
    [
      [60000, 'saving', undefined],
      [60000, 'saving', undefined],
      [0, 'waiting', 'short'],
    ]
  );
  const rest = headMonths(
    dueInJanuary([{month: '2027-02-01', choice: 'rest'}]),
    gone,
    1,
    '2027-03-03'
  );
  assert.deepEqual(
    rest.map(m => [m.given, m.state]),
    [
      [60000, 'saving'],
      [60000, 'saving'],
      [15000, 'saving'],
      [0, 'reached'],
    ]
  );
  const more = headMonths(
    dueInJanuary([
      {month: '2027-02-01', choice: 'more_time', by: '2027-04-30'},
    ]),
    gone,
    1,
    '2027-02-03'
  );
  assert.deepEqual([more[2].given, more[2].by], [5000, '2027-04']);
});

test('an answer counts only for the month it was given for: an earlier entry that moves the question asks again', () => {
  const answered = {
    ...holiday(true, [{month: '2027-01-01', choice: 'pause'}]),
    from: '2026-11-01',
  };
  const ms = headMonths(
    answered,
    [{date: '2026-12-02', type: 'move', n: 120000}],
    1,
    '2027-01-05'
  );
  assert.deepEqual(
    ms.map(m => [m.state, m.ask, m.given]),
    [
      ['saving', undefined, 9231],
      ['saving', undefined, 9231],
      ['reached', undefined, 0],
    ],
    'reached in January, as answered'
  );
  const moved = headMonths(
    answered,
    [{date: '2026-11-05', type: 'move', n: 120000}],
    1,
    '2027-01-05'
  );
  assert.deepEqual(
    moved.map(m => [m.state, m.ask, m.again]),
    [
      ['saving', undefined, undefined],
      ['waiting', 'reached', true],
      ['waiting', undefined, undefined],
    ],
    'now reached in December'
  );
});

test('the income check: what budget heads get, each in rupees at its own rate, with moves, against what came in', () => {
  const today = '2026-12-18';
  /**
   * Make a head for the income check, with its months up to today.
   *
   * @param h - The head, with its currency.
   * @returns The head, with its months.
   */
  const head = (
    h: HeadDef & {currency: string; amount_main?: number}
  ): IncomeHead => ({...h, months: headMonths(h, [], 1, today)});
  const from = '2026-11-01';
  const heads = [
    head({currency: 'INR', kind: 'monthly', amount: 3000000, from}), // Rent
    // Groceries
    head({currency: 'INR', kind: 'monthly', amount: 1500000, from}),
    // Car insurance: a twelfth
    head({currency: 'INR', kind: 'yearly', amount: 1800000, from}),
    head({
      currency: 'USD',
      kind: 'monthly',
      amount: 1000,
      amount_main: 85000,
      from,
    }), // Cloud storage, $10.00 = ₹850.00
    head({
      currency: 'USD',
      kind: 'yearly',
      amount: 12000,
      amount_main: 1020000,
      from,
    }), // $120.00 = ₹10,200.00: a twelfth is ₹850.00
    // Made before version 8. Thus it counts nothing.
    head({currency: 'USD', kind: 'monthly', amount: 1000, from}),
    head({
      currency: 'INR',
      kind: 'monthly',
      amount: 500000,
      from: '2026-12-05',
    }), // Added in December.
  ];
  const moves = [
    {date: '2026-12-20', n: 1000000},
    {date: '2026-10-31', n: 99},
  ];
  const came = [
    {date: '2026-11-01', n: 10000000},
    {date: '2026-12-01', n: 12000000},
    {date: '2026-12-15', n: 50000},
    {date: '2026-12-15', n: 1},
  ];
  const [nov, dec, ...rest] = incomeMonths(
    [{from, amount: 12000000}],
    'INR',
    heads,
    moves,
    came,
    1,
    today
  );
  assert.equal(rest.length, 0, "to today's month");
  assert.deepEqual(nov, {
    start: from,
    name: '2026-11',
    expected: 12000000,
    given: 4820000,
    cameIn: 10000000,
    days: ['2026-11-01'],
  });
  assert.deepEqual(dec, {
    start: '2026-12-01',
    name: '2026-12',
    expected: 12000000,
    given: 4820000 + 500000 + 1000000,
    cameIn: 12050001,
    days: ['2026-12-01', '2026-12-15'],
  });
  // A target in dollars ($1,000.00 = ₹85,000.00) that saves $80.00 this month
  // counts ₹6,800.00.
  const target: IncomeHead = {
    currency: 'USD',
    kind: 'target',
    target: 100000,
    amount_main: 8500000,
    months: [
      {
        start: '2026-12-01',
        name: '',
        carried: 0,
        given: 8000,
        movedIn: 0,
        movedOut: 0,
        spent: 0,
        refunded: 0,
        left: 0,
        put: 0,
        state: 'saving',
      },
    ],
  };
  assert.equal(
    incomeMonths(
      [{from: '2026-12-01', amount: 1}],
      'INR',
      [target],
      [],
      [],
      1,
      today
    )[0].given,
    680000
  );
  assert.deepEqual(
    incomeMonths([], 'INR', heads, moves, came, 1, today),
    [],
    'not set'
  );
  assert.deepEqual(
    incomeMonths(
      [{from: '2027-01-01', amount: 1}],
      'INR',
      heads,
      [],
      [],
      1,
      today
    ),
    [],
    'from a later month'
  );
});

test("the month's day changed (version 23): to the last working day from February, the month before running short", () => {
  const s: Schedule = {
    base: 1,
    days: [{from: '2027-02', rule: 'last_working'}],
    early: [],
  };
  assert.deepEqual(
    ['2027-01', '2027-02', '2027-03', '2027-07', '2027-12'].map(lastWorking),
    ['2027-01-29', '2027-02-26', '2027-03-31', '2027-07-30', '2027-12-31']
  );
  assert.deepEqual(
    [
      monthStart('2027-01-28', s),
      monthStart('2027-01-29', s),
      monthName('2027-01-29', s),
      nextStart('2027-01-01', s),
      nextStart('2027-01-29', s),
    ],
    ['2027-01-01', '2027-01-29', '2027-02', '2027-01-29', '2027-02-26'],
    'February from Fri 29 Jan, March from Fri 26 Feb'
  );
  assert.deepEqual(
    [
      dayOf('2027-01-10', s).of,
      namedStart('2028-01', s),
      monthName('2027-12-31', s),
    ],
    [28, '2027-12-31', '2028-01'],
    'January runs short, to 28 Jan'
  );
  const later: Schedule = {
    base: 25,
    days: [{from: '2027-02', day: 1}],
    early: [],
  };
  assert.deepEqual(
    [
      monthStart('2027-01-31', later),
      nextStart('2026-12-25', later),
      dayOf('2027-01-31', later).of,
    ],
    ['2026-12-25', '2027-02-01', 38],
    'from the 25th to the 1st: January runs long'
  );
  assert.equal(scheduleProblem(s), null);
});

test('a month started early (version 23): up to 7 days before, for that month only', () => {
  const s: Schedule = {
    base: 1,
    days: [],
    early: [{month: '2027-01', on: '2026-12-27'}],
  };
  assert.deepEqual(
    [
      monthStart('2026-12-26', s),
      monthStart('2026-12-27', s),
      monthName('2026-12-27', s),
      nextStart('2026-12-01', s),
      nextStart('2026-12-27', s),
      dayOf('2026-12-10', s).of,
    ],
    ['2026-12-01', '2026-12-27', '2027-01', '2026-12-27', '2027-02-01', 26]
  );
  assert.equal(scheduleProblem(s), null);
  assert.equal(
    scheduleProblem({...s, early: [{month: '2027-01', on: '2026-12-24'}]}),
    'bad_field',
    '8 days early'
  );
  assert.equal(
    scheduleProblem({...s, early: [{month: '2027-01', on: '2027-01-01'}]}),
    'bad_field',
    'not before its start'
  );
});
