// The statement dates and due dates of a credit card (step 4, part 5). A day is
// 1 to 31. If a month does not have that day, the last day of the month
// replaces it (1a).
import * as readers from './check.ts';

export type CardDays = {statement_day: number; due_day: number};

/**
 * Read the statement day and the due day of a card account.
 *
 * @param f - The fields of the account.
 * @returns The days of the card.
 * @throws Malformed if one of the days is missing or is not a number.
 */
export const cardDays = (f: Record<string, unknown>): CardDays => ({
  statement_day: readers.num(f.statement_day, 'statement_day'),
  due_day: readers.num(f.due_day, 'due_day'),
});

/**
 * Write a number with two digits.
 *
 * @param n - The number.
 * @returns The number as text, with a 0 before it if it has one digit.
 */
const pad = (n: number) => String(n).padStart(2, '0');
/**
 * Find the last day of a month.
 *
 * @param y - The year.
 * @param m - The month, 1 to 12.
 * @returns The number of the last day.
 */
const lastDay = (y: number, m: number) =>
  new Date(Date.UTC(y, m, 0)).getUTCDate(); // m: 1 to 12
/**
 * Make the date of a day in a month.
 *
 * @param y - The year.
 * @param m - The month, 1 to 12.
 * @param d - The day, 1 to 31. If the month does not have it, the last day of
 *   the month replaces it.
 * @returns The date, as YYYY-MM-DD.
 */
const onDay = (y: number, m: number, d: number) =>
  `${y}-${pad(m)}-${pad(Math.min(d, lastDay(y, m)))}`;
/**
 * Get the year and the month of a date.
 *
 * @param day - The date, as YYYY-MM-DD.
 * @returns The year and the month.
 */
const ym = (day: string): [number, number] => [
  +day.slice(0, 4),
  +day.slice(5, 7),
];
/**
 * Get the month after a month.
 *
 * @param ym - The year and the month.
 * @returns The year and the month of the next month.
 */
const next = ([y, m]: [number, number]): [number, number] =>
  m === 12 ? [y + 1, 1] : [y, m + 1];
/**
 * Get the month before a month.
 *
 * @param ym - The year and the month.
 * @returns The year and the month of the month before.
 */
const prev = ([y, m]: [number, number]): [number, number] =>
  m === 1 ? [y - 1, 12] : [y, m - 1];

/**
 * Find the statement date in the month of a day.
 *
 * @param c - The days of the card.
 * @param day - The day, as YYYY-MM-DD.
 * @returns The statement date.
 */
export const statementIn = (c: CardDays, day: string): string =>
  onDay(...ym(day), c.statement_day);

/**
 * Tell if a day is a statement date.
 *
 * @param c - The days of the card.
 * @param day - The day, as YYYY-MM-DD.
 * @returns True if the day is the statement date of its month.
 */
export const isStatementDate = (c: CardDays, day: string): boolean =>
  statementIn(c, day) === day;

/**
 * Find the latest statement on or before a day.
 *
 * @param c - The days of the card.
 * @param day - The day, as YYYY-MM-DD.
 * @returns The date of the statement.
 */
export function statementOn(c: CardDays, day: string): string {
  const s = statementIn(c, day);
  return s <= day ? s : onDay(...prev(ym(day)), c.statement_day);
}

/**
 * Find the statement after a statement.
 *
 * @param c - The days of the card.
 * @param statement - The date of the statement.
 * @returns The date of the next statement.
 */
export const statementAfter = (c: CardDays, statement: string): string =>
  onDay(...next(ym(statement)), c.statement_day);

/**
 * Find the due date of a statement.
 *
 * This is the first due day after the statement date, in the same month or in
 * the next month (1a).
 *
 * @param c - The days of the card.
 * @param statement - The date of the statement.
 * @returns The due date.
 */
export function dueFor(c: CardDays, statement: string): string {
  const same = onDay(...ym(statement), c.due_day);
  return same > statement ? same : onDay(...next(ym(statement)), c.due_day);
}

/**
 * List the statements from one day to a different day, with the oldest first.
 *
 * @param c - The days of the card.
 * @param from - The first day, as YYYY-MM-DD.
 * @param to - The last day, as YYYY-MM-DD.
 * @returns The dates of the statements.
 */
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
