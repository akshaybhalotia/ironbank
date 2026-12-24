// A credit card's statement and due dates (step 4, part 5). Days are 1 to 31; one a month lacks is its last day (1a).
import * as readers from './check.ts';

export type CardDays = {statement_day: number; due_day: number};

/**
 * Read a card account's statement and due days.
 *
 * @param f - The account's fields.
 * @returns The card's days.
 * @throws Malformed if either day is missing or not a number.
 */
export const cardDays = (f: Record<string, unknown>): CardDays => ({
  statement_day: readers.num(f.statement_day, 'statement_day'),
  due_day: readers.num(f.due_day, 'due_day'),
});

const pad = (n: number) => String(n).padStart(2, '0');
const lastDay = (y: number, m: number) =>
  new Date(Date.UTC(y, m, 0)).getUTCDate(); // m: 1 to 12
const onDay = (y: number, m: number, d: number) =>
  `${y}-${pad(m)}-${pad(Math.min(d, lastDay(y, m)))}`;
const ym = (day: string): [number, number] => [
  +day.slice(0, 4),
  +day.slice(5, 7),
];
const next = ([y, m]: [number, number]): [number, number] =>
  m === 12 ? [y + 1, 1] : [y, m + 1];
const prev = ([y, m]: [number, number]): [number, number] =>
  m === 1 ? [y - 1, 12] : [y, m - 1];

// The statement date in a day's month.
export const statementIn = (c: CardDays, day: string): string =>
  onDay(...ym(day), c.statement_day);

export const isStatementDate = (c: CardDays, day: string): boolean =>
  statementIn(c, day) === day;

// The latest statement on or before a day.
export function statementOn(c: CardDays, day: string): string {
  const s = statementIn(c, day);
  return s <= day ? s : onDay(...prev(ym(day)), c.statement_day);
}

// The statement after one.
export const statementAfter = (c: CardDays, statement: string): string =>
  onDay(...next(ym(statement)), c.statement_day);

// Its due date: the first due day after the statement date, in the same month or the next (1a).
export function dueFor(c: CardDays, statement: string): string {
  const same = onDay(...ym(statement), c.due_day);
  return same > statement ? same : onDay(...next(ym(statement)), c.due_day);
}

// Statements from one day to another, oldest first.
export function statementsBetween(
  c: CardDays,
  from: string,
  to: string
): string[] {
  const out: string[] = [];
  for (let s = statementIn(c, from); s <= to; s = statementAfter(c, s))
    if (s >= from) out.push(s);
  return out;
}
