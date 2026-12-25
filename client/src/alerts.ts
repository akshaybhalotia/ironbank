// The text of the alert that a member gets about their own account (answers 10,
// 22, 23b). The notification from the engine and the Notifications screen use
// the same words (review C.1.6). This file has no side effects. The caller
// gives the names and the amount, with their formats already applied.

import {readDaySet, readEarly} from './months.ts';
import * as readers from './check.ts';

export type PaidFrom = {
  by: string;
  type: string;
  action: string;
  yours: string; // "your Credit card"
  amount: string; // in the currency of your account
  head?: string; // the budget head of a spend or a refund
  side?: 'from' | 'to';
  // For a transfer: which side is yours, and the name of the other account.
  other?: string;
};

/**
 * Write the alert about an entry that names the account of a member.
 *
 * @param p - The entry, with the names and the amount as text.
 * @returns The text of the alert.
 */
export function paidFromText(p: PaidFrom): string {
  const verb =
    p.action === 'delete'
      ? 'deleted'
      : p.action === 'restore'
        ? 'restored'
        : 'changed';
  if (p.type === 'transfer') {
    const other = p.other ?? 'an account';
    const route =
      p.side === 'from'
        ? `from ${p.yours} to ${other}`
        : `from ${other} to ${p.yours}`;
    return p.action === 'create'
      ? `${p.by} moved ${p.amount} ${route}`
      : `${p.by} ${verb} the transfer ${route}`;
  }
  const head = p.head ?? 'a budget head';
  const refund = p.type === 'refund';
  if (p.action !== 'create')
    return `${p.by} ${verb} ${head}, ${refund ? 'refunded to' : 'paid from'} ${p.yours}`;
  return refund
    ? `${p.by} moved ${p.amount} to ${p.yours}, a refund for ${head}`
    : `${p.by} paid ${p.amount} for ${head} from ${p.yours}`;
}

// What a member sees about a debt or a settling that names them (build.md,
// Step 4, Debts, answer 9a). The text comes from the copy on their own device.
// Examples: "Partner paid ₹750.00 for you", "Partner settled ₹1,250.00 with
// you".
export type DebtNews = {
  by: string;
  type: string;
  action: string;
  amount: string;
  other: string; // the other person that it names
  // For a debt: you paid, or you owe. For a settling: you paid it, or you got
  // the money.
  you: 'paid' | 'owe';
};

/**
 * Write the text about a debt or a settling that names a member.
 *
 * @param p - The debt or settling, with the names and the amount as text.
 * @returns The text.
 */
export function debtText(p: DebtNews): string {
  const debt = p.type === 'debt';
  if (p.action !== 'create') {
    const verb =
      p.action === 'delete'
        ? 'deleted'
        : p.action === 'restore'
          ? 'restored'
          : 'changed';
    return `${p.by} ${verb} ${debt ? 'a debt' : 'a settling'} of ${p.amount} between you and ${p.other}`;
  }
  // "Partner recorded that you paid ₹750.00 for them"
  const whom = p.by === p.other ? 'them' : p.other;
  if (debt)
    return p.you === 'owe'
      ? `${p.other} paid ${p.amount} for you`
      : `${p.by} recorded that you paid ${p.amount} for ${whom}`;
  return p.you === 'owe'
    ? `${p.other} settled ${p.amount} with you`
    : `${p.by} recorded that you settled ${p.amount} with ${whom}`;
}

/**
 * Write the text about a draft that a member made live (step 5, 2a, round 2).
 *
 * For example: "Partner made Salary hike live: 3 changes from January".
 *
 * @param by - The name of the member.
 * @param reason - The name of the draft.
 * @param changes - The number of changes.
 * @param month - The first month of the changes, as "YYYY-MM".
 * @returns The text.
 */
export function modelText(
  by: string,
  reason: string,
  changes: number,
  month: string
): string {
  const name = new Date(
    +month.slice(0, 4),
    +month.slice(5, 7) - 1,
    1
  ).toLocaleDateString('en-GB', {month: 'long'});
  return `${by} made ${reason} live: ${changes} ${changes === 1 ? 'change' : 'changes'} from ${name}`;
}

// The text about the month's day (step 5, part 4, 1a). The code compares the
// record of the workspace before and after the change. Examples:
// - "Partner changed the month's day to the last working day, from February"
// - "Partner started January early, on 27 Dec"
// - "Partner undid January's early start"
type DayFields = {days?: unknown; early?: unknown};
/**
 * Get the name of a month.
 *
 * @param ym - The month, as "YYYY-MM".
 * @returns The full name of the month, for example "January".
 */
const monthWord = (ym: string) =>
  new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 1).toLocaleDateString(
    'en-GB',
    {month: 'long'}
  );
/**
 * Write a day as an ordinal number.
 *
 * @param n - The number.
 * @returns The number with its suffix, for example "1st" or "25th".
 */
const ordinal = (n: number) =>
  `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
/**
 * Write the setting of the month's day in words.
 *
 * @param x - The setting: a day, or a rule.
 * @returns "the last working day", or the day as an ordinal number, for example
 *   "the 25th".
 */
export const settingWords = (x: {day?: number; rule?: string}): string =>
  x.rule === 'last_working'
    ? 'the last working day'
    : `the ${ordinal(x.day ?? 1)}`;
/**
 * Write the text about a change to the month's day.
 *
 * @param by - The name of the member who made the change.
 * @param before - The fields of the workspace before the change.
 * @param after - The fields of the workspace after the change.
 * @returns The text, or null if the month's day did not change.
 */
export const dayText = (
  by: string,
  before: DayFields,
  after: DayFields
): string | null => {
  const x = dayChange(before, after);
  return x && `${by} ${x}`;
};
/**
 * Write the text about a change to the month's day, without the name of the
 * member.
 *
 * For example: "changed the month's day to the 25th, from March".
 *
 * @param before - The fields of the workspace before the change.
 * @param after - The fields of the workspace after the change.
 * @returns The text, or null if the month's day did not change.
 * @throws Malformed if a list of days or early starts is not correct.
 */
export function dayChange(before: DayFields, after: DayFields): string | null {
  const [e0, e1] = [
    readers.listOf(before.early ?? [], readEarly, 'early'),
    readers.listOf(after.early ?? [], readEarly, 'early'),
  ];
  const added = e1.find(x => !e0.some(y => y.month === x.month));
  if (added)
    return `started ${monthWord(added.month)} early, on ${new Date(`${added.on}T00:00:00`).toLocaleDateString('en-GB', {day: 'numeric', month: 'short'})}`;
  const gone = e0.find(x => !e1.some(y => y.month === x.month));
  if (gone) return `undid ${monthWord(gone.month)}'s early start`;
  const d1 = readers.listOf(after.days ?? [], readDaySet, 'days');
  const d0 = readers.listOf(before.days ?? [], readDaySet, 'days');
  if (
    d0.length === d1.length &&
    d0.every(
      (x, i) =>
        x.from === d1[i].from && x.day === d1[i].day && x.rule === d1[i].rule
    )
  )
    // Do not compare with JSON, because the order of the keys can be different
    // (review C.2.10).
    return null;
  const last = d1.at(-1);
  return last
    ? `changed the month's day to ${settingWords(last)}, from ${monthWord(last.from)}`
    : null;
}

/**
 * Write the text about a snapshot that is not correct.
 *
 * The snapshot did not pass the check on the device of a different member
 * (step 7, Q4 b). Or a check found that it did not agree with its log (13b).
 *
 * @param place - The name of the workspace.
 * @param maker - The name of the member whose device made the snapshot, or
 *   null.
 * @param madeOn - The date of the snapshot, or null.
 * @param differed - True if the snapshot did not agree with its log.
 * @returns The text.
 */
export const snapshotText = (
  place: string,
  maker: string | null,
  madeOn: string | null,
  differed = false
): string =>
  `${place}'s saved copy ${differed ? 'was different from its log' : 'did not pass the check'}. Made by ${maker ?? "a member's device"}${madeOn ? ` on ${madeOn}` : ''}. Your devices use the log.`;
