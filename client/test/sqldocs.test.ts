import assert from "node:assert/strict";
import { test } from "node:test";
import { columnAbout, EXAMPLES, samples } from "../src/sqldocs.ts";

test("the console's tables in words: a column's description, its table's first; up to three different values, shortened", () => {
  assert.equal(columnAbout("heads", "kind"), "monthly, yearly, years or target");
  assert.match(columnAbout("entries", "amount"), /^Whole minor units: 123450 in INR \(minor 2\) is ₹1,234\.50/);
  assert.equal(columnAbout("entries", "nothing"), "");
  const t = { name: "accounts", columns: ["name", "id"], rows: [["Cash", "ab".repeat(16)], ["Cash", null], ["", "cd"], ["Salary", "ef"], ["Card", "gh"], ["Loan", "ij"]] };
  assert.deepEqual(samples(t, "name"), ["Cash", "Salary", "Card"]);
  assert.deepEqual(samples(t, "id"), ["abababababab…", "cd", "ef"]);
  assert.equal(EXAMPLES.length, 3);
});
