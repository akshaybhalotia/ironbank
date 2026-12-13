// Content rules (rule 4): each change judged by the rules version it carries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RULES_VERSION, contentProblem, type Existing } from "../src/content.ts";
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
    ["name", ""], ["name", "x".repeat(61)], ["type", "loan_taken"], ["type", "Savings"], ["currency", "inr"], ["currency", "RUPEE"],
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
