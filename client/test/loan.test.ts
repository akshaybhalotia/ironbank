// The tests of the plan of a loan. The tests compare the plan with the numbers
// of the agreed drawings, which are calculated to the paisa (2b).
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {
  addPeriod,
  changeTerms,
  emiSplit,
  fromBase,
  rebase,
  reworkEmis,
  compounded,
  emiCount,
  emiFor,
  emisToClear,
  interest,
  leftBefore,
  type Loan,
  MAX_EMIS,
  periodRate,
  plan,
  planStart,
  type Segment,
} from '../src/loan.ts';

/**
 * Make one set of terms with a yearly rate, monthly EMIs and `split: 'p'`.
 *
 * @param rate - The yearly rate (90000 is 9%).
 * @param emi - The EMI.
 * @param emis - The number of EMIs.
 * @param from - The number of the first EMI that these terms cover (1 is the
 *   first EMI).
 * @returns The terms.
 */
const monthly = (
  rate: number,
  emi: number,
  emis: number,
  from = 1
): Segment => ({
  from,
  rate,
  rate_per: 'y',
  every: 1,
  every_unit: 'm',
  split: 'p',
  emi,
  emis,
});

// The car loan is ₹6,00,000 at 9% a year, with 60 monthly EMIs from 5 Jan 2026.
const CAR_TERMS = monthly(90000, 0, 60);
const CAR_EMI = emiFor(600000_00, periodRate(CAR_TERMS), 60);
const car: Loan = {
  principal: 600000_00,
  first_emi: '2026-01-05',
  terms: [{...CAR_TERMS, emi: CAR_EMI}],
};

test("the car loan's EMI, plan and last EMI", () => {
  assert.equal(CAR_EMI, 12455_01);
  const rows = plan(car);
  assert.equal(rows.length, 60);
  assert.deepEqual(rows[0], {
    k: 1,
    date: '2026-01-05',
    emi: 12455_01,
    principal: 7955_01,
    interest: 4500_00,
    left: 592044_99,
  });
  assert.equal(rows[11].left, 500502_04, 'planned after a year');
  assert.deepEqual(
    [rows[59].date, rows[59].emi, rows[59].left],
    ['2030-12-05', 12455_32, 0],
    "the last EMI clears what's left"
  );
  assert.equal(planStart(car), '2025-12-05');
});

test('a part-payment brings the end forward, at the same EMI', () => {
  const rows = plan(car, {paid: [{date: '2026-06-20', amount: 50000_00}]});
  assert.equal(rows[11].left, 448209_41);
  assert.deepEqual([rows[12].principal, rows[12].interest], [9093_44, 3361_57]);
  assert.equal(rows.length, 55);
  assert.deepEqual(
    [rows.at(-1)!.date, rows.at(-1)!.emi],
    ['2030-07-05', 1246_25]
  );
});

// The home loan is ₹40,00,000 at 8.50% a year, with 240 monthly EMIs from 5 Apr
// 2022. It uses the EMI of the lender. It was added on 1 Dec 2026.
const home: Loan = {
  principal: 4000000_00,
  first_emi: '2022-04-05',
  terms: [monthly(85000, 34714_00, 240)],
};

test("a loan already running: the lender's EMI, and what's owed on the day it's added", () => {
  assert.equal(
    emiFor(4000000_00, periodRate(home.terms[0]), 240),
    34712_93,
    'from the rate and tenure'
  );
  assert.equal(
    leftBefore(home, '2026-12-01'),
    3563307_84,
    'after the 56 EMIs due before that day'
  );
  const rows = plan(home);
  assert.equal(rows.length, 240);
  assert.deepEqual(
    [rows.at(-1)!.date, rows.at(-1)!.emi],
    ['2042-03-05', 34043_06]
  );
});

test('changing the terms from an EMI keeps the end, unless the EMI is typed', () => {
  const t = {
    rate: 87500,
    rate_per: 'y' as const,
    every: 1,
    every_unit: 'm' as const,
    split: 'p' as const,
  };
  const terms = changeTerms(home, 58, t);
  assert.equal(plan(home)[56].left, 3553833_94, 'left then, from the plan');
  assert.deepEqual(
    terms.map(s => [s.from, s.emi, s.emis]),
    [
      [1, 34714_00, 240],
      [58, 35237_14, 183],
    ]
  );
  const rows = plan({...home, terms});
  assert.equal(rows.length, 240);
  assert.equal(rows[56].left, 3553833_94, 'the old terms up to the 57th');
  assert.equal(
    rows[57].interest,
    interest(3553833_94, terms[1]),
    'the new rate from the 58th'
  );
  assert.equal(rows.at(-1)!.date, '2042-03-05');
  const typed = changeTerms(home, 58, t, 40000_00);
  assert.ok(typed[1].emis < 183, 'a bigger EMI ends it sooner');
  const ended = plan({...home, terms: typed});
  assert.equal(ended.length, 57 + typed[1].emis);
  assert.equal(ended.at(-1)!.left, 0);
  assert.deepEqual(
    changeTerms(home, 1, t).map(s => s.from),
    [1],
    'from the first EMI corrects the terms from the start'
  );
});

test('start: from the day it was added, what was owed then', () => {
  const rows = plan(home, {start: {date: '2026-12-01', left: 3560000_00}});
  assert.equal(
    rows[55].left,
    3563307_84,
    'EMIs before that day follow the plan'
  );
  assert.equal(
    rows[56].interest,
    interest(3560000_00, home.terms[0]),
    'the next starts from what was owed'
  );
});

test('rates in proportion and compounded (8)', () => {
  assert.equal(periodRate(CAR_TERMS), 0.0075);
  assert.equal(compounded(90000, 'y', 1, 'm'), 7207323316, '0.7207% a month');
  const c: Segment = {
    ...CAR_TERMS,
    split: 'c',
    period_rate: compounded(90000, 'y', 1, 'm'),
    emi: 1,
  };
  assert.equal(interest(600000_00, c), 4324_39);
  assert.equal(
    interest(1000_00, {
      ...CAR_TERMS,
      rate_per: 'd',
      rate: 500,
      every: 1,
      every_unit: 'w',
    }),
    3_50,
    '0.05% a day for a week'
  );
});

test('0%, weekly, yearly and month-end EMIs', () => {
  const zero: Loan = {
    principal: 35000_00,
    first_emi: '2026-03-10',
    terms: [monthly(0, emiFor(35000_00, 0, 10), 10)],
  };
  const z = plan(zero);
  assert.deepEqual(
    [z.length, z[0].emi, z[0].interest, z.at(-1)!.left],
    [10, 3500_00, 0, 0]
  );
  const weekly: Loan = {
    principal: 13000_00,
    first_emi: '2026-01-01',
    terms: [{...monthly(0, 1000_00, 13), every: 2, every_unit: 'w'}],
  };
  assert.deepEqual(
    plan(weekly)
      .slice(0, 2)
      .map(r => r.date),
    ['2026-01-01', '2026-01-15']
  );
  const yearly: Loan = {
    principal: 10000_00,
    first_emi: '2028-02-29',
    terms: [{...monthly(100000, 5000_00, 2), every: 1, every_unit: 'y'}],
  };
  assert.deepEqual(
    plan(yearly).map(r => r.date),
    ['2028-02-29', '2029-02-28']
  );
  assert.deepEqual(
    [1, 2, 3].map(n => addPeriod('2026-01-31', n, 'm')),
    ['2026-02-28', '2026-03-31', '2026-04-30']
  );
  assert.equal(
    plan({...zero, terms: [{...zero.terms[0], emis: 1}]})[0].emi,
    35000_00,
    'a single EMI clears it all'
  );
});

test('how many EMIs a tenure makes, whole or refused (7a)', () => {
  assert.equal(emiCount(5, 'y', 1, 'm'), 60);
  assert.equal(emiCount(26, 'w', 2, 'w'), 13);
  assert.equal(emiCount(1, 'y', 2, 'w'), null);
  assert.equal(emiCount(1, 'y', 1, 'd'), 365);
});

test('an EMI too small to cover the interest, and nonsense the rules let through, stay bounded', () => {
  const tiny: Segment = {...CAR_TERMS, emi: 4000_00};
  assert.ok(tiny.emi <= interest(600000_00, tiny));
  assert.equal(emisToClear(600000_00, tiny), MAX_EMIS);
  const rows = plan({...car, terms: [{...tiny, emis: 3}]});
  assert.equal(rows.length, 3);
  assert.ok(rows[2].emi > 600000_00, 'the last EMI clears it, however big');
  const daily: Loan = {
    principal: Number.MAX_SAFE_INTEGER,
    first_emi: '2026-01-01',
    terms: [
      {
        ...CAR_TERMS,
        rate: 100_000_000,
        every_unit: 'd',
        emi: 1,
        emis: MAX_EMIS,
      },
    ],
  };
  assert.ok(
    plan(daily).length <= MAX_EMIS,
    "stops once what's left is past what a number can hold"
  );
  assert.deepEqual(plan({...car, terms: []}), [], 'no schedule, no plan');
});

test("terms at the rules' limits end the plan by year 9999, without throwing", () => {
  for (const everyUnit of ['d', 'w', 'm', 'y'] as const) {
    const rows = plan({
      principal: 100_000_000_00,
      first_emi: '2026-01-05',
      terms: [
        {
          from: 1,
          rate: 0,
          rate_per: 'y',
          every: 1000,
          every_unit: everyUnit,
          split: 'p',
          emi: 1,
          emis: MAX_EMIS,
        },
      ],
    });
    assert.ok(
      rows.length > 0 &&
        rows.every(
          r => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.date < '9999-12-31'
        ),
      everyUnit
    );
  }
  assert.equal(
    planStart({
      principal: 1,
      first_emi: '0005-01-01',
      terms: [
        {
          from: 1,
          rate: 0,
          rate_per: 'y',
          every: 1000,
          every_unit: 'y',
          split: 'p',
          emi: 1,
          emis: 1,
        },
      ],
    }),
    '0001-01-01'
  );
});

test('a new amount works every EMI out again, and each set of terms still ends where it did', () => {
  const half = reworkEmis(car, 300000_00);
  assert.equal(half[0].emi, 6227_51); // Exactly ₹6,227.5066.
  assert.equal(
    plan({...car, principal: 300000_00, terms: half}).at(-1)!.date,
    plan(car).at(-1)!.date
  );
  const changed = {
    ...home,
    terms: changeTerms(
      home,
      58,
      {rate: 87500, rate_per: 'y', every: 1, every_unit: 'm', split: 'p'},
      36000_00
    ),
  };
  const more = reworkEmis(changed, 4100000_00);
  assert.ok(
    more[0].emi > 34714_00 && more[1].emi !== 36000_00,
    "the lender's EMI is dropped"
  );
  assert.deepEqual(
    more.map(t => [t.from, t.emis]),
    changed.terms.map(t => [t.from, t.emis])
  );
  assert.equal(
    plan({...changed, principal: 4100000_00, terms: more}).length,
    plan(changed).length
  );
});

test('EMIs worked out from what was left: only money back after that day counts as early (12b)', () => {
  // ₹40,000.00 was lent on 2 Nov. ₹15,000.00 came back on 20 Dec. On 1 Jan,
  // the EMIs were calculated: 10 EMIs at 0% from 5 Jan, on the ₹25,000.00 that
  // was left.
  const l: Loan = {
    principal: 25000_00,
    first_emi: '2027-01-05',
    terms: [
      {
        from: 1,
        rate: 0,
        rate_per: 'y',
        every: 1,
        every_unit: 'm',
        split: 'p',
        emi: 2500_00,
        emis: 10,
      },
    ],
  };
  const day = '2027-01-01';
  const paid = [
    {date: '2026-12-20', amount: 15000_00},
    {date: day, amount: 1000_00},
    {date: '2027-02-20', amount: 5000_00},
  ];
  const p = fromBase(l, paid, day, 25000_00);
  assert.deepEqual(
    p.paid,
    [paid[2]],
    'money back on or before the day is already in what was left'
  );
  assert.equal(p.rows.at(-1)!.date, '2027-08-05', 'two EMIs early, not eight');
  // ₹2,500.00 has a date before the day, but it was recorded later. It counts
  // on that day. Thus the end moves, but the EMIs do not change.
  const late = fromBase(l, paid, day, 22500_00);
  assert.deepEqual(late.paid[0], {date: day, amount: 2500_00, late: true});
  assert.equal(late.rows.at(-1)!.date, '2027-07-05');
  const asLent = plan(
    {...l, principal: 40000_00, terms: [{...l.terms[0], emi: 4000_00}]},
    {start: {date: '2026-11-02', left: 40000_00}, paid: paid.slice(0, 1)}
  );
  assert.equal(
    asLent.at(-1)!.date,
    '2027-07-05',
    'worked out on the amount lent: three months early'
  );
});

test("Edit on EMIs worked out on what was left: worked out again on what's left that day, ending where they did (14a)", () => {
  const l: Loan = {
    principal: 25000_00,
    first_emi: '2027-01-05',
    terms: [
      {
        from: 1,
        rate: 0,
        rate_per: 'y',
        every: 1,
        every_unit: 'm',
        split: 'p',
        emi: 2500_00,
        emis: 10,
      },
    ],
  };
  const r = rebase(l, 27000_00)!;
  assert.equal(r.emi_base, 27000_00);
  assert.equal(r.terms[0].emi, 2700_00);
  assert.equal(
    plan({...l, principal: r.emi_base, terms: r.terms}).at(-1)!.date,
    plan(l).at(-1)!.date
  );
  assert.equal(rebase(l, 0), null);
});

test("an EMI recorded: its interest on what's actually left, the last one clearing it (3a, 13a)", () => {
  const paid = plan(car, {paid: [{date: '2026-06-20', amount: 50000_00}]});
  const dec = emiSplit(car, '2026-12-05', paid[10].left)!;
  assert.deepEqual(
    dec,
    {
      amount: 12455_01,
      principal: paid[11].principal,
      interest: paid[11].interest,
    },
    'as the plan with the part-payment says'
  );
  assert.ok(
    dec.interest < plan(car)[11].interest,
    "less than the first plan's, after the part-payment"
  );
  assert.equal(
    emiSplit(car, '2026-12-06', paid[10].left),
    null,
    'no EMI falls due that day'
  );
  const rows = plan(car);
  assert.deepEqual(emiSplit(car, '2030-12-05', rows[58].left), {
    amount: rows[59].emi,
    principal: rows[58].left,
    interest: rows[59].interest,
  });
  const small = emiSplit(car, '2027-01-05', 1000_00)!;
  assert.equal(
    small.amount,
    1000_00 + small.interest,
    "what's left and its interest, when that's less than the EMI"
  );
});
