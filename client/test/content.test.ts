// Content rules (rule 4): each change judged by the rules version it carries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RULES_VERSION, contentProblem, effects, type Context, type Existing } from "../src/content.ts";
import type { Fields } from "../src/wire.ts";

const WS = "00".repeat(16);
const ID = "11".repeat(16);
const none = { exists: false, deleted: false };
const there = { exists: true, deleted: false };
const check = (type: string, action: string, payload: Fields, existing: Existing = none, rules = RULES_VERSION) =>
  contentProblem(WS, type, type === "workspace" ? WS : ID, action, payload, existing, rules);

const account: Fields = { name: "Joint savings", type: "savings", currency: "INR", minor: 2, opening: 12000000, opened: "2026-12-01" };

test("an account: created with every required field, under version 2", () => {
  assert.equal(check("account", "create", account), null);
  assert.equal(check("account", "create", { ...account, type: "own", own_type: "Gold", owed: false, closed: false }), null);
  assert.equal(check("account", "create", { ...account, opening: -1240000 }), null, "owed, signed as held");
  for (const name of Object.keys(account)) {
    const { [name]: _, ...rest } = account;
    assert.equal(check("account", "create", rest), "missing_field", name);
  }
});

test("an account's fields are checked", () => {
  const bad: [string, Fields[string]][] = [
    ["name", ""], ["name", "x".repeat(61)], ["type", "loan"], ["type", "Savings"], ["currency", "inr"], ["currency", "RUPEE"],
    ["minor", 4], ["minor", -1], ["minor", 1.5 as any], ["opening", 2 ** 53], ["opening", "100"], ["opened", "2026-02-30"],
    ["opened", "1-12-2026"], ["closed", 1], ["owed", "yes"], ["own_type", "y".repeat(31)], ["nickname", "x"],
  ];
  for (const [name, value] of bad) assert.equal(check("account", "create", { ...account, [name]: value }), "bad_field", `${name}: ${value}`);
  assert.equal(check("account", "create", { ...account, name: "बचत 🙂".repeat(12) }), null, "60 code points, any script");
  assert.equal(check("account", "create", { ...account, name: "बचत 🙂".repeat(12) + "!" }), "bad_field", "61 code points");
});

test("an account's currency and decimal places never change", () => {
  assert.equal(check("account", "update", { name: "Savings", opening: 0, opened: "2026-12-02", closed: true }, there), null);
  assert.equal(check("account", "update", { currency: "USD" }, there), "fixed_field");
  assert.equal(check("account", "update", { minor: 0 }, there), "fixed_field");
});

test("an empty account can be deleted, under version 2", () => {
  assert.equal(check("account", "delete", {}, there), null);
  assert.equal(check("account", "delete", {}, none), "no_such_entity");
});

test("a change carrying version 1 knows no accounts and no main currency, whatever this app knows", () => {
  assert.equal(check("account", "create", account, none, 1), "unknown_entity_type");
  assert.equal(check("workspace", "update", { currency: "INR" }, there, 1), "bad_field");
  assert.equal(check("workspace", "update", { currency: "INR" }, there, 2), null);
  assert.equal(check("workspace", "create", { name: "Home" }, none, 1), null);
  assert.equal(check("workspace", "create", { name: "Home" }, none, 2), null, "the main currency is optional");
  assert.equal(check("workspace", "create", { currency: "INR" }, none, 2), null, "a personal workspace's record: no name");
  assert.equal(check("workspace", "create", { currency: "INR" }, none, 1), "bad_field", "version 1 knows no currency");
  assert.equal(check("workspace", "create", {}, none, 1), "missing_field", "version 1 needs the name");
});

test("an account closes only at a zero balance, and stays at zero while closed", () => {
  const open = { ...there, fields: { ...account, opening: 0 } };
  const nonZero = { ...there, fields: account };
  const closed = { ...there, fields: { ...account, opening: 0, closed: true } };
  assert.equal(check("account", "update", { closed: true }, open), null);
  assert.equal(check("account", "update", { closed: true }, nonZero), "not_zero");
  assert.equal(check("account", "update", { closed: true, opening: 0 }, nonZero), null, "zeroed and closed in one change");
  assert.equal(check("account", "update", { opening: 500 }, closed), "not_zero", "no money into a closed account");
  assert.equal(check("account", "update", { name: "Old savings" }, closed), null);
  assert.equal(check("account", "update", { closed: false, opening: 500 }, closed), null, "reopened first");
  assert.equal(check("account", "create", { ...account, closed: true }), "not_zero");
});

test("a deleted account takes no more changes, and your own type needs its name", () => {
  const gone = { exists: true, deleted: true, fields: account };
  assert.equal(check("account", "update", { name: "Back?" }, gone), "no_such_entity");
  assert.equal(check("account", "delete", {}, gone), "no_such_entity");
  assert.equal(check("account", "create", { ...account, type: "own" }), "missing_field");
  assert.equal(check("account", "update", { type: "own" }, { ...there, fields: account }), "missing_field");
  assert.equal(check("account", "update", { type: "own" }, { ...there, fields: { ...account, own_type: "Gold" } }), null, "named in an earlier change");
});

// --- version 3: transfers and income, judged against the accounts as each change finds them -------------------

const acct = (n: number) => new Uint8Array(16).fill(n);
const [SAV, CASH, TRAVEL, OLD, GONE, ME, LEFT] = [1, 2, 3, 4, 5, 6, 7].map(acct);
const ACCOUNTS = new Map<number, { fields: Fields; deleted: boolean }>([
  [1, { fields: account, deleted: false }],
  [2, { fields: { ...account, name: "Cash in hand", type: "cash" }, deleted: false }],
  [3, { fields: { ...account, name: "Travel card", currency: "USD" }, deleted: false }],
  [4, { fields: { ...account, name: "Old savings", opening: 0, closed: true }, deleted: false }],
  [5, { fields: account, deleted: true }],
]);
// entries: [account, amount, date] already on the books.
function ctx(entries: [Uint8Array, number, string][] = []): Context {
  const on = (a: Uint8Array) => entries.filter(([x]) => x[0] === a[0]);
  return {
    account: (id) => ACCOUNTS.get(id[0]) ?? null,
    moved: (a) => on(a).reduce((s, [, n]) => s + n, 0),
    firstEntry: (a) => on(a).map(([, , d]) => d).sort()[0] ?? null,
    isMember: (u) => u[0] === ME[0],
    entry: (id) => ENTRIES.get(id[0]) ?? null,
  };
}
// Live entries by id: a transfer from savings to cash (8), income into savings (9), and a correction to cash (10).
const ENTRIES = new Map<number, { type: string; fields: Fields }>([
  [8, { type: "transfer", fields: { from: acct(1), to: acct(2), amount: 150000, date: "2026-12-13" } }],
  [9, { type: "income", fields: { account: acct(1), amount: 31200, kind: "interest", whose: acct(6), date: "2026-12-11" } }],
  [10, { type: "correction", fields: { account: acct(2), amount: 4000, date: "2026-12-12" } }],
]);
const v3 = (type: string, action: string, payload: Fields, existing: Existing = none, c = ctx(), rules = RULES_VERSION, entity = ID) =>
  contentProblem(WS, type, entity, action, payload, existing, rules, c);
const SAV_HEX = "01".repeat(16);

const transfer: Fields = { from: SAV, to: CASH, amount: 150000, date: "2026-12-13", note: "For the week" };
const income: Fields = { account: SAV, amount: 8500000, kind: "salary", whose: ME, date: "2026-12-09" };

test("a transfer: between two open accounts, from their starting day, one amount for one currency", () => {
  assert.equal(v3("transfer", "create", transfer), null);
  assert.equal(v3("transfer", "create", { ...transfer, note: "" }), null, "a note can be empty");
  assert.equal(v3("transfer", "create", { ...transfer, note: "वेतन 🙂".repeat(28) + "ab" }), null, "200 code points, any script");
  assert.equal(v3("transfer", "create", { ...transfer, note: "x".repeat(201) }), "bad_field");
  assert.equal(v3("transfer", "create", { ...transfer, to: SAV }), "same_account");
  assert.equal(v3("transfer", "create", { ...transfer, amount_to: 150000 }), "bad_field", "nothing is converted");
  assert.equal(v3("transfer", "create", { ...transfer, to: TRAVEL }), "missing_field", "two currencies: both amounts");
  assert.equal(v3("transfer", "create", { ...transfer, to: TRAVEL, amount_to: 20000 }), null);
  assert.equal(v3("transfer", "create", { ...transfer, date: "2026-11-30" }), "before_start");
  assert.equal(v3("transfer", "create", { ...transfer, date: "2026-12-01" }), null, "the starting day itself counts");
  assert.equal(v3("transfer", "create", { ...transfer, to: OLD }), "account_closed");
  assert.equal(v3("transfer", "create", { ...transfer, to: GONE }), "no_account");
  assert.equal(v3("transfer", "create", { ...transfer, to: acct(9) }), "no_account");
  for (const [name, value] of [["amount", 0], ["amount", -5], ["amount", 1.5], ["from", new Uint8Array(15)], ["date", "13 Dec"], ["fee", 1]] as const) {
    assert.equal(v3("transfer", "create", { ...transfer, [name]: value }), "bad_field", `${name}: ${value}`);
  }
  for (const name of ["from", "to", "amount", "date"]) {
    const { [name]: _, ...rest } = transfer;
    assert.equal(v3("transfer", "create", rest), "missing_field", name);
  }
});

test("a change carrying version 2 knows no transfers or income", () => {
  assert.equal(v3("transfer", "create", transfer, none, ctx(), 2), "unknown_entity_type");
  assert.equal(v3("income", "create", income, none, ctx(), 2), "unknown_entity_type");
});

test("an entry is checked as the change leaves it, and an entry on a closed account can't change", () => {
  const existing = { ...there, fields: transfer };
  assert.equal(v3("transfer", "update", { note: "Groceries" }, existing), null);
  assert.equal(v3("transfer", "update", { to: TRAVEL }, existing), "missing_field", "moved to another currency: a second amount");
  assert.equal(v3("transfer", "update", { to: TRAVEL, amount_to: 20000 }, existing), null);
  const twoCurrencies = { ...there, fields: { ...transfer, to: TRAVEL, amount_to: 20000 } };
  assert.equal(v3("transfer", "update", { to: CASH }, twoCurrencies), "bad_field", "back to one currency, the second amount must go");
  assert.equal(v3("transfer", "update", { to: CASH, amount_to: 0 }, twoCurrencies), null);
  const onClosed = { ...there, fields: { ...transfer, to: OLD } };
  assert.equal(v3("transfer", "update", { note: "x" }, onClosed), "account_closed");
  assert.equal(v3("transfer", "update", { to: CASH }, onClosed), "account_closed", "not even moving it off");
  assert.equal(v3("transfer", "delete", {}, onClosed), "account_closed");
  assert.equal(v3("transfer", "delete", {}, existing), null);
  assert.equal(v3("transfer", "delete", {}, none), "no_such_entity");
});

test("income: into an open account, whose is a member when it's set", () => {
  assert.equal(v3("income", "create", income), null);
  assert.equal(v3("income", "create", { ...income, whose: LEFT }), "not_member");
  assert.equal(v3("income", "create", { ...income, kind: "bonus" }), "bad_field");
  assert.equal(v3("income", "create", { ...income, account: OLD }), "account_closed");
  const theirs = { ...there, fields: { ...income, whose: LEFT } };
  assert.equal(v3("income", "update", { amount: 9000000 }, theirs), null, "a member who has since left keeps their income");
  assert.equal(v3("income", "update", { whose: LEFT }, theirs), "not_member", "but can't be named again");
});

test("account rules that depend on entries hold whatever version a change carries", () => {
  const entries = ctx([[SAV, -150000, "2026-12-13"], [SAV, 150000, "2026-12-14"]]);
  const sav = { ...there, fields: account };
  for (const rules of [2, 3]) {
    assert.equal(v3("account", "delete", {}, sav, entries, rules, SAV_HEX), "has_entries", `version ${rules}`);
    assert.equal(v3("account", "delete", {}, sav, ctx(), rules, SAV_HEX), null, `no entries, version ${rules}`);
    assert.equal(v3("account", "update", { opened: "2026-12-14" }, sav, entries, rules, SAV_HEX), "has_entries", `starting day past an entry, version ${rules}`);
    assert.equal(v3("account", "update", { opened: "2026-12-13" }, sav, entries, rules, SAV_HEX), null, `on the first entry's day, version ${rules}`);
    const zeroStart = { ...there, fields: { ...account, opening: 0 } };
    assert.equal(v3("account", "update", { closed: true }, zeroStart, ctx([[SAV, 5000, "2026-12-13"]]), rules, SAV_HEX), "not_zero", `the whole balance, version ${rules}`);
    assert.equal(v3("account", "update", { closed: true }, { ...there, fields: { ...account, opening: 150000 } }, ctx([[SAV, -150000, "2026-12-13"]]), rules, SAV_HEX), null, `moved out to zero, version ${rules}`);
  }
});

test("what an entry adds to each account", () => {
  assert.deepEqual(effects("transfer", transfer), [[SAV, -150000], [CASH, 150000]]);
  assert.deepEqual(effects("transfer", { ...transfer, to: TRAVEL, amount_to: 20000 }), [[SAV, -150000], [TRAVEL, 20000]]);
  assert.deepEqual(effects("transfer", { ...transfer, amount_to: 0 }), [[SAV, -150000], [CASH, 150000]]);
  assert.deepEqual(effects("income", income), [[SAV, 8500000]]);
  assert.deepEqual(effects("account", account), []);
});

// --- version 4: corrections and reconciles -------------------------------------------------------------------

const correction: Fields = { account: CASH, amount: 4000, date: "2026-12-12" };

test("a correction: more or less money on an open account, from its starting day, never changed", () => {
  assert.equal(v3("correction", "create", correction), null);
  assert.equal(v3("correction", "create", { ...correction, amount: -4000, note: "Couldn't find it" }), null, "less money");
  assert.equal(v3("correction", "create", { ...correction, amount: 0 }), "bad_field");
  assert.equal(v3("correction", "create", { ...correction, account: OLD }), "account_closed");
  assert.equal(v3("correction", "create", { ...correction, date: "2026-11-30" }), "before_start");
  assert.equal(v3("correction", "create", correction, none, ctx(), 3), "unknown_entity_type", "version 3 knows none");
  const there3 = { ...there, fields: correction };
  assert.equal(v3("correction", "update", { amount: 5000 }, there3), "fixed_field", "delete it and reconcile again");
  assert.equal(v3("correction", "delete", {}, there3), null);
  assert.deepEqual(effects("correction", { ...correction, amount: -4000 }), [[CASH, -4000]]);
});

test("a reconcile: an open account, the entries it ticked on that account, kept as it is", () => {
  const reconcile: Fields = { account: SAV, date: "2026-12-12", balance: 12031200, ticked: [acct(9)] };
  assert.equal(v3("reconcile", "create", reconcile), null);
  assert.equal(v3("reconcile", "create", { ...reconcile, ticked: [] }), null, "nothing to tick");
  assert.equal(v3("reconcile", "create", { ...reconcile, ticked: [acct(9), acct(8)] }), null, "a transfer out of it counts");
  assert.equal(v3("reconcile", "create", { ...reconcile, ticked: [acct(10)] }), "bad_tick", "a correction on another account");
  assert.equal(v3("reconcile", "create", { ...reconcile, ticked: [acct(11)] }), "bad_tick", "no such entry");
  assert.equal(v3("reconcile", "create", { ...reconcile, ticked: ["x" as any] }), "bad_field");
  assert.equal(v3("reconcile", "create", { ...reconcile, account: OLD }), "account_closed");
  assert.equal(v3("reconcile", "create", { ...reconcile, date: "2026-11-01" }), "before_start");
  assert.equal(v3("reconcile", "create", reconcile, none, ctx(), 3), "unknown_entity_type");
  const kept = { ...there, fields: reconcile };
  assert.equal(v3("reconcile", "update", { balance: 1 }, kept), "fixed_field");
  assert.equal(v3("reconcile", "delete", {}, kept), "not_deletable");
});

test("an account whose only entry is a correction still has entries", () => {
  const cash = { ...there, fields: { ...account, name: "Cash in hand", opening: 0 } };
  assert.equal(v3("account", "delete", {}, cash, ctx([[CASH, 4000, "2026-12-12"]]), RULES_VERSION, "02".repeat(16)), "has_entries");
});

// --- loans (version 5) ---

const segment: Fields = { from: 1, rate: 90000, rate_per: "y", every: 1, every_unit: "m", split: "p", emi: 1245501, emis: 60 };
const loan: Fields = { ...account, name: "Car loan", type: "loan_taken", opening: -60000000, principal: 60000000, first_emi: "2026-01-05", terms: [segment] };
const without = (f: Fields, ...names: string[]) => Object.fromEntries(Object.entries(f).filter(([k]) => !names.includes(k)));

test("a loan: version 5's account types, with their terms", () => {
  assert.equal(check("account", "create", loan), null);
  assert.equal(check("account", "create", { ...loan, type: "loan_given", lent_to: "Friend", opening: 4000000, principal: 4000000, terms: [] }), null, "no schedule");
  assert.equal(check("account", "create", without({ ...loan, type: "loan_given" }, "first_emi", "terms")), null, "no terms at all");
  assert.equal(check("account", "create", { ...loan, terms: [{ ...segment, split: "c", period_rate: 7207323316 }] }), null, "compounded");
  assert.equal(check("account", "create", { ...loan, terms: [segment, { ...segment, from: 58, rate: 87500, emis: 183 }] }), null, "changed from the 58th");
  assert.equal(check("account", "create", { ...loan, emi_base: 2500000, emi_base_on: "2027-01-01" }), null, "EMIs worked out from what was left");
  assert.equal(check("account", "create", { ...loan, emi_base: 2500000 }), "missing_field", "the amount needs its day");
  assert.equal(check("account", "create", { ...loan, emi_base_on: "2027-01-01" }), "missing_field");
  assert.equal(check("account", "create", without(loan, "principal")), "missing_field");
  assert.equal(check("account", "create", without(loan, "first_emi")), "missing_field", "terms need the first EMI's day");
});

test("a change carrying version 4 knows no loans", () => {
  assert.equal(check("account", "create", { ...account, type: "loan_taken" }, none, 4), "bad_field");
  assert.equal(check("account", "create", loan, none, 4), "bad_field");
  assert.equal(check("account", "update", { principal: 1 }, { ...there, fields: account }, 4), "bad_field");
  assert.equal(check("account", "update", { emi_base: 1 }, { ...there, fields: loan }, 4), "bad_field");
});

test("a loan's fields are checked", () => {
  const bad: Fields[] = [
    { lent_to: "Friend" }, // only on a loan given
    { principal: 0 }, { emi_base: 0, emi_base_on: "2027-01-01" }, { emi_base: 1, emi_base_on: "2027-02-30" }, { first_emi: "2026-02-30" }, { terms: {} as any }, { terms: [[1]] as any },
    { terms: [{ ...segment, from: 2 }] }, { terms: [segment, { ...segment, from: 1 }] }, { terms: [segment, { ...segment, from: 61 }] },
    { terms: [{ ...segment, extra: 1 }] }, { terms: [without(segment, "emis")] }, { terms: [{ ...segment, period_rate: 1 }] },
    { terms: [{ ...segment, split: "c" }] }, { terms: [{ ...segment, rate: -1 }] }, { terms: [{ ...segment, every: 0 }] },
    { terms: [{ ...segment, every_unit: "q" }] }, { terms: [{ ...segment, emis: 0 }] }, { terms: [{ ...segment, emi: 0 }] },
    { terms: Array.from({ length: 101 }, (_, i) => ({ ...segment, from: i + 1, emis: 200 })) },
  ];
  for (const f of bad) assert.equal(check("account", "create", { ...loan, ...f }), "bad_field", JSON.stringify(f));
  assert.equal(check("account", "create", { ...account, principal: 100 }), "bad_field", "loan fields on a savings account");
  assert.equal(check("account", "create", { ...account, terms: [] }), "bad_field");
  assert.equal(check("account", "create", { ...account, emi_base: 100 }), "bad_field");
  assert.equal(check("account", "create", { ...account, emi_base_on: "2027-01-01" }), "bad_field");
});

test("a loan stays the loan it was, and its terms can change", () => {
  const was = { ...there, fields: loan };
  assert.equal(check("account", "update", { terms: [segment, { ...segment, from: 13, emi: 1300000, emis: 48 }] }, was), null);
  assert.equal(check("account", "update", { terms: [] }, was), null, "no schedule any more");
  assert.equal(check("account", "update", { type: "loan_given" }, was), "bad_field");
  assert.equal(check("account", "update", { type: "savings" }, was), "bad_field");
  assert.equal(check("account", "update", { type: "loan_taken", principal: 100 }, { ...there, fields: account }), "bad_field", "a savings account doesn't become a loan");
  // Whatever version a change claims: an older app can't turn a loan into something else either.
  for (const rules of [2, 3, 4]) assert.equal(check("account", "update", { type: "savings" }, was, rules), "bad_field", `version ${rules}`);
});

