// The SQL console's tables in words (step 6, part 4): what each table and column holds, a few of its values, as
// Metabase's data reference shows them, and examples to start from (12a). Pure.

import type { Cell, Table } from "./exports.ts";

export type ConsoleTable = { name: string; about: string; columns: { name: string; type: string; about: string; samples: string[] }[] };

export const TABLE_ABOUT: Record<string, string> = {
  entries: "Every spend, refund, transfer, income, EMI, correction and move between budget heads, one row each",
  accounts: "Your accounts, and the ones members let this household use",
  heads: "Budget heads, by group",
  months: "Each budget head's months: what it got, spent and had left",
  groups: "Groups of budget heads",
  entry_tags: "Each entry's tags, one row per tag",
  members: "Who's in this workspace, and their role",
  currencies: "Each currency here and its minor: the places after the point",
  changes: "Every change accepted: when, who, to what kind of record",
};

const AMOUNT = "Whole minor units: 123450 in INR (minor 2) is ₹1,234.50. Divide by 10 to the power of minor";
const ABOUT: Record<string, string> = {
  kind: "spend, refund, transfer, income, emi, correction or moved",
  "heads.kind": "monthly, yearly, years or target",
  "changes.kind": "The kind of record changed: spend, head, account…",
  date: "YYYY-MM-DD",
  month: "YYYY-MM, the budget month",
  opened: "YYYY-MM-DD",
  at: "When, in UTC, as 2026-12-23T10:15:00.000Z",
  amount: AMOUNT, other_amount: `The other side's, in its currency. ${AMOUNT}`, head_amount: `In the budget head's currency. ${AMOUNT}`,
  main_amount: `In the main currency, where the entry has one. ${AMOUNT}`, opening: AMOUNT, balance: AMOUNT,
  got: AMOUNT, spent: AMOUNT, left: AMOUNT,
  currency: "Three letters, as INR", other_currency: "Three letters, as INR", head_currency: "Three letters, as INR", main_currency: "Three letters, as INR",
  minor: "Places after the point: 2 for INR, 0 for JPY",
  account: "The account's name", other_account: "A transfer's other account, or the loan an EMI pays",
  head: "The budget head's name", group: "The group's name", income_kind: "For income: salary, interest, gain or other",
  note: "As typed", tags: "Joined with ;", recorded_by: "Who added it", who: "Who made the change",
  "accounts.type": "savings, current, card, cash, wallet, deposit, pf, mf, own, a loan's kind, or member", whose: "Home, or the member whose account it is", closed: "1 if closed",
  stopped: "1 if stopped", "members.role": "earner, spender, viewer, or a role's name", action: "create, update, delete or restore",
  id: "Its ID, to join on", head_id: "The budget head's ID (heads.id)", entry_id: "The entry's ID (entries.id)", record_id: "The record's ID",
  tag: "One tag", name: "Its name",
};
export const columnAbout = (table: string, column: string): string => ABOUT[`${table}.${column}`] ?? ABOUT[column] ?? "";

// Up to three different values a column has, shortened, as a hint (Metabase's sample values).
export function samples(t: Table, column: string, n = 3): string[] {
  const i = t.columns.indexOf(column);
  const out: string[] = [];
  for (const r of t.rows) {
    const v: Cell = r[i];
    if (v === null || v === "") continue;
    let s = String(v);
    if (s.length > 24) s = `${s.slice(0, 12)}…`;
    if (!out.includes(s)) out.push(s);
    if (out.length === n) break;
  }
  return out;
}

export const EXAMPLES: { name: string; sql: string }[] = [
  { name: "Spends by budget head this year", sql: "select head, currency, sum(amount) / 100.0 as spent\nfrom entries\nwhere kind = 'spend' and date >= strftime('%Y', 'now') || '-01-01'\ngroup by head, currency\norder by spent desc" },
  { name: "The 20 biggest spends", sql: "select date, head, note, amount / 100.0 as amount, currency\nfrom entries\nwhere kind = 'spend'\norder by amount desc\nlimit 20" },
  { name: "Each month's spends", sql: "select substr(date, 1, 7) as month, currency, sum(amount) / 100.0 as spent\nfrom entries\nwhere kind = 'spend'\ngroup by month, currency\norder by month" },
];
