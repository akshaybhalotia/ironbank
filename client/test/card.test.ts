// The tests of the dates of a credit card (src/card.ts): the statement dates
// and the due dates.
import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {
  dueFor,
  isStatementDate,
  statementAfter,
  statementOn,
  statementsBetween,
} from '../src/card.ts';

test("a card's dates: the due date is the first due day after the statement, in its month or the next (1a)", () => {
  const next = {statement_day: 15, due_day: 5};
  assert.equal(dueFor(next, '2026-12-15'), '2027-01-05');
  const same = {statement_day: 1, due_day: 20};
  assert.equal(dueFor(same, '2026-12-01'), '2026-12-20');
  assert.equal(
    dueFor({statement_day: 10, due_day: 10}, '2027-03-10'),
    '2027-04-10',
    "the same day is the next month's"
  );
});

test("a card's dates: a day a month lacks is its last day", () => {
  const c = {statement_day: 31, due_day: 30};
  assert.equal(statementOn(c, '2027-02-27'), '2027-01-31');
  assert.equal(statementOn(c, '2027-02-28'), '2027-02-28');
  assert.ok(
    isStatementDate(c, '2027-02-28') &&
      !isStatementDate(c, '2027-02-27') &&
      isStatementDate(c, '2027-04-30')
  );
  assert.equal(dueFor(c, '2027-01-31'), '2027-02-28', 'the 30th in February');
  assert.equal(dueFor(c, '2027-02-28'), '2027-03-30');
  assert.equal(statementAfter(c, '2027-02-28'), '2027-03-31');
});

test("a card's statements: the latest on or before a day, and those between two days", () => {
  const c = {statement_day: 15, due_day: 5};
  assert.equal(statementOn(c, '2026-12-15'), '2026-12-15');
  assert.equal(statementOn(c, '2026-12-14'), '2026-11-15');
  assert.equal(statementOn(c, '2027-01-03'), '2026-12-15', "over a year's end");
  assert.deepEqual(statementsBetween(c, '2026-10-20', '2027-01-15'), [
    '2026-11-15',
    '2026-12-15',
    '2027-01-15',
  ]);
});
