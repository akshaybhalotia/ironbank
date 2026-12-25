// The tests of the rules that repeat (src/repeat.ts): their dates, weekends,
// the time of day, and what a rule posts.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {
  dates,
  makes,
  nth,
  onceFor,
  releaseAt,
  ruleEntry,
  ruleLoan,
  shift,
} from '../src/repeat.ts';
import type {Fields} from '../src/wire.ts';

test("a rule's dates: every so many units, the 29th to 31st on a shorter month's last day, or the last day", () => {
  const monthly = {every: 1, unit: 'm' as const, start: '2027-01-31'};
  assert.deepEqual(dates(monthly, '2027-01-01', '2027-04-30'), [
    '2027-01-31',
    '2027-02-28',
    '2027-03-31',
    '2027-04-30',
  ]);
  assert.ok(
    makes(monthly, '2027-02-28') &&
      !makes(monthly, '2027-02-27') &&
      !makes(monthly, '2026-12-31')
  );
  const last = {
    every: 1,
    unit: 'm' as const,
    start: '2027-02-28',
    last_day: true,
  };
  assert.deepEqual(dates(last, '2027-02-01', '2027-04-30'), [
    '2027-02-28',
    '2027-03-31',
    '2027-04-30',
  ]);
  assert.equal(
    nth({every: 1, unit: 'm', start: '2027-02-28'}, 1),
    '2027-03-28',
    'without it, the same day of the month'
  );
  const fortnight = {every: 2, unit: 'w' as const, start: '2027-01-04'};
  assert.deepEqual(dates(fortnight, '2027-01-10', '2027-02-15'), [
    '2027-01-18',
    '2027-02-01',
    '2027-02-15',
  ]);
  assert.ok(makes(fortnight, '2027-03-01') && !makes(fortnight, '2027-01-11'));
  assert.ok(
    makes({every: 1, unit: 'y', start: '2028-02-29'}, '2029-02-28'),
    'a leap day, in a year without one'
  );
  const ended = {...monthly, ends: '2027-03-31'};
  assert.deepEqual(dates(ended, '2027-01-01', '2027-12-31'), [
    '2027-01-31',
    '2027-02-28',
  ]);
  assert.ok(!makes(ended, '2027-03-31'), 'nothing on or after its end');
  assert.equal(
    dates(
      {every: 1, unit: 'd', start: '2027-01-01'},
      '2030-06-01',
      '2030-06-03'
    ).length,
    3,
    'skips ahead to the window'
  );
});

test("weekends move to the Friday before or the Monday after, per rule; 00:05 in the rule's time zone", () => {
  // 2 Jan 2027 is a Saturday.
  assert.equal(shift('2027-01-02', 'before'), '2027-01-01');
  assert.equal(shift('2027-01-03', 'before'), '2027-01-01');
  assert.equal(shift('2027-01-02', 'after'), '2027-01-04');
  assert.equal(shift('2027-01-03', 'after'), '2027-01-04');
  assert.equal(shift('2027-01-03', 'keep'), '2027-01-03');
  assert.equal(shift('2027-01-05', 'after'), '2027-01-05', 'a weekday stays');
  assert.equal(
    new Date(releaseAt('2027-01-05', 'Asia/Kolkata')).toISOString(),
    '2027-01-04T18:35:00.000Z'
  );
  assert.equal(
    new Date(releaseAt('2027-07-05', 'Europe/London')).toISOString(),
    '2027-07-04T23:05:00.000Z',
    'summer time'
  );
  assert.equal(
    new Date(releaseAt('2027-01-05', 'Nowhere/Else')).toISOString(),
    '2027-01-05T00:05:00.000Z'
  );
});

/**
 * Make a look-up of a loan of one type, as the context of the content rules
 * does.
 *
 * @param type - The type of the loan account.
 * @param deleted - True if the loan is deleted.
 * @returns The look-up.
 */
function loanLookup(type: string, deleted = false) {
  return () => ({
    deleted,
    fields: {
      type,
      principal: 60000000,
      first_emi: '2026-01-05',
      terms: [
        {
          from: 1,
          rate: 90000,
          rate_per: 'y',
          every: 1,
          every_unit: 'm',
          split: 'p',
          emi: 1245501,
          emis: 60,
        },
      ],
    },
  });
}

test('what a rule posts, and its loan, written once for the engine and the content rules (review A.4)', () => {
  const r: Fields = {
    kind: 'spend',
    entry: {amount: 100, note: 'Rent'},
    weekends: 'before',
    once: [
      {due: '2027-01-01', fields: {amount: 150}},
      {due: '2027-02-01', skip: true},
    ],
  };
  assert.deepEqual(ruleEntry(r, '2027-01-01'), {
    amount: 150,
    note: 'Rent',
    date: '2027-01-01',
  });
  assert.deepEqual(
    ruleEntry(r, '2027-05-01'),
    {amount: 100, note: 'Rent', date: '2027-04-30'},
    'a Saturday, moved back'
  );
  assert.equal(onceFor(r, '2027-02-01')?.skip, true);
  const emi = {kind: 'emi', entry: {loan: new Uint8Array(16)}};
  assert.ok(ruleLoan(emi, loanLookup('loan_taken')));
  assert.equal(
    ruleLoan(emi, loanLookup('savings')),
    null,
    "not a loan's type: the engine's copy used to allow it"
  );
  assert.equal(ruleLoan(emi, loanLookup('loan_taken', true)), null);
  assert.equal(ruleLoan(r, loanLookup('loan_taken')), null);
});
