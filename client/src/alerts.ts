// What a member's alert about their own account says (answers 10, 22, 23b): one wording for the engine's push and the
// Notifications screen (review C.1.6). Plain: the caller supplies names and the amount, already formatted.

export type PaidFrom = {
  by: string; type: string; action: string;
  yours: string; // "your Credit card"
  amount: string; // in your account's currency
  head?: string; // a spend's or refund's budget head
  side?: "from" | "to"; other?: string; // a transfer's: which side is yours, and the other account's name
};

export function paidFromText(p: PaidFrom): string {
  const verb = p.action === "delete" ? "deleted" : p.action === "restore" ? "restored" : "changed";
  if (p.type === "transfer") {
    const other = p.other ?? "an account";
    const route = p.side === "from" ? `from ${p.yours} to ${other}` : `from ${other} to ${p.yours}`;
    return p.action === "create" ? `${p.by} moved ${p.amount} ${route}` : `${p.by} ${verb} the transfer ${route}`;
  }
  const head = p.head ?? "a budget head";
  const refund = p.type === "refund";
  if (p.action !== "create") return `${p.by} ${verb} ${head}, ${refund ? "refunded to" : "paid from"} ${p.yours}`;
  return refund ? `${p.by} put ${p.amount} back on ${p.yours}, a refund for ${head}` : `${p.by} paid ${p.amount} for ${head} from ${p.yours}`;
}

// What a member is told about a debt or settling that names them (build.md, Step 4, Debts; answer 9a), from their own
// device's copy: "Partner paid ₹750.00 for you", "Partner settled ₹1,250.00 with you".
export type DebtNews = {
  by: string; type: string; action: string; amount: string;
  other: string; // the other person it names
  you: "paid" | "owe"; // a debt: you paid, or you owe; a settling: you paid it, or were paid
};

export function debtText(p: DebtNews): string {
  const debt = p.type === "debt";
  if (p.action !== "create") {
    const verb = p.action === "delete" ? "deleted" : p.action === "restore" ? "restored" : "changed";
    return `${p.by} ${verb} ${debt ? "a debt" : "a settling"} of ${p.amount} between you and ${p.other}`;
  }
  const whom = p.by === p.other ? "them" : p.other; // "Partner recorded that you paid ₹750.00 for them"
  if (debt) return p.you === "owe" ? `${p.other} paid ${p.amount} for you` : `${p.by} recorded that you paid ${p.amount} for ${whom}`;
  return p.you === "owe" ? `${p.other} settled ${p.amount} with you` : `${p.by} recorded that you settled ${p.amount} with ${whom}`;
}

// A draft made live (step 5; 2a, round 2): "Partner made Salary hike live: 3 changes from January". month: "YYYY-MM".
export function modelText(by: string, reason: string, changes: number, month: string): string {
  const name = new Date(+month.slice(0, 4), +month.slice(5, 7) - 1, 1).toLocaleDateString("en-GB", { month: "long" });
  return `${by} made ${reason} live: ${changes} ${changes === 1 ? "change" : "changes"} from ${name}`;
}
