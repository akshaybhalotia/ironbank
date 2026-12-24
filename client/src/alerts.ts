// What a member's alert about their own account says (answers 10, 22, 23b): one wording for the engine's push and the
// Notifications screen (review C.1.6). Plain: the caller supplies names and the amount, already formatted.

import {readDaySet, readEarly} from './months.ts';
import * as readers from './check.ts';

export type PaidFrom = {
  by: string;
  type: string;
  action: string;
  yours: string; // "your Credit card"
  amount: string; // in your account's currency
  head?: string; // a spend's or refund's budget head
  side?: 'from' | 'to';
  other?: string; // a transfer's: which side is yours, and the other account's name
};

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
    ? `${p.by} put ${p.amount} back on ${p.yours}, a refund for ${head}`
    : `${p.by} paid ${p.amount} for ${head} from ${p.yours}`;
}

// What a member is told about a debt or settling that names them (build.md, Step 4, Debts; answer 9a), from their own
// device's copy: "Partner paid ₹750.00 for you", "Partner settled ₹1,250.00 with you".
export type DebtNews = {
  by: string;
  type: string;
  action: string;
  amount: string;
  other: string; // the other person it names
  you: 'paid' | 'owe'; // a debt: you paid, or you owe; a settling: you paid it, or were paid
};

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
  const whom = p.by === p.other ? 'them' : p.other; // "Partner recorded that you paid ₹750.00 for them"
  if (debt)
    return p.you === 'owe'
      ? `${p.other} paid ${p.amount} for you`
      : `${p.by} recorded that you paid ${p.amount} for ${whom}`;
  return p.you === 'owe'
    ? `${p.other} settled ${p.amount} with you`
    : `${p.by} recorded that you settled ${p.amount} with ${whom}`;
}

// A draft made live (step 5; 2a, round 2): "Partner made Salary hike live: 3 changes from January". month: "YYYY-MM".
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

// The month's day (step 5, part 4; 1a): "Partner changed the month's day to the last working day, from February",
// "Partner started January early, on 27 Dec", "Partner undid January's early start". Worked out from the workspace's
// record before and after.
type DayFields = {days?: unknown; early?: unknown};
const monthWord = (ym: string) =>
  new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 1).toLocaleDateString(
    'en-GB',
    {month: 'long'}
  );
const ordinal = (n: number) =>
  `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
export const settingWords = (x: {day?: number; rule?: string}) =>
  x.rule === 'last_working'
    ? 'the last working day'
    : `the ${ordinal(x.day ?? 1)}`;
export const dayText = (
  by: string,
  before: DayFields,
  after: DayFields
): string | null => {
  const x = dayChange(before, after);
  return x && `${by} ${x}`;
};
// The same, without who: "changed the month's day to the 25th, from March".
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
    return null; // not by JSON: keys' order (review C.2.10)
  const last = d1.at(-1);
  return last
    ? `changed the month's day to ${settingWords(last)}, from ${monthWord(last.from)}`
    : null;
}

// A snapshot that didn't check out on another member's device (step 7, Q4 b), or that a check found didn't match (13b).
export const snapshotText = (
  place: string,
  maker: string | null,
  madeOn: string | null,
  differed = false
): string =>
  `${place}'s saved copy ${differed ? "didn't match its log" : "didn't check out"}. Made by ${maker ?? "a member's device"}${madeOn ? ` on ${madeOn}` : ''}. Your devices use the log.`;
