// Analytics (step 6, part 1): ranges of months and the sums the views show.
import { test } from "node:test";
import assert from "node:assert/strict";
import { longTerm, monthsIn, resolveRange, totals, yearsOf, type Cell } from "../src/analytics.ts";

const cell = (x: Partial<Cell>): Cell => ({ given: 0, got: 0, spent: 0, left: 0, carried: 0, paused: false, waiting: false, planned: null, ...x });

test("ranges: presets move on with the month; a picked one stands", () => {
  assert.deepEqual(resolveRange(null, "2027-01"), { key: "12", from: "2026-02", to: "2027-01" });
  assert.deepEqual(resolveRange("6", "2027-01"), { key: "6", from: "2026-08", to: "2027-01" });
  assert.deepEqual(resolveRange("year", "2027-03"), { key: "year", from: "2027-01", to: "2027-03" });
  assert.deepEqual(resolveRange("lastyear", "2027-03"), { key: "lastyear", from: "2026-01", to: "2026-12" });
  assert.deepEqual(resolveRange("2025-04..2026-03", "2027-01"), { key: "2025-04..2026-03", from: "2025-04", to: "2026-03" });
  assert.equal(resolveRange("2026-05..2026-01", "2027-01").key, "12", "backwards: the default");
  assert.equal(resolveRange("2010-01..2026-01", "2027-01").key, "12", "more than ten years: the default");
  assert.deepEqual(monthsIn("2026-11", "2027-02"), ["2026-11", "2026-12", "2027-01", "2027-02"]);
  assert.deepEqual(yearsOf(["2026-11", "2026-12", "2027-01"]), ["2026", "2027"]);
});

test("totals: over and under counts monthly heads and your share of Home; long-term heads only in got and spent", () => {
  const rows = [
    { kind: "monthly", cells: [cell({ got: 1200000, spent: 1300000 }), cell({ got: 1200000, spent: 900000 })] },
    { kind: "home", cells: [cell({ got: 500000, spent: 500000 }), null] },
    { kind: "yearly", cells: [cell({ got: 1000000, spent: 6400000 }), cell({ got: 1000000 })] },
  ];
  const t = totals(rows, 2, false);
  assert.deepEqual(t.map((x) => [x.got, x.spent, x.under]), [[2700000, 8200000, -100000], [2200000, 900000, 300000]]);
});

test("totals in the main currency: a head without a main amount is left out and counted, and so are entries", () => {
  const rows = [
    { kind: "monthly", cells: [cell({ got: 10000, spent: 5000 })], main: [{ got: 830000, spent: 420000, missing: 1 }] },
    { kind: "monthly", cells: [cell({ got: 10000 })], main: [{ got: null, spent: 0, missing: 0 }] },
  ];
  const [t] = totals(rows, 1, true);
  assert.deepEqual([t!.got, t!.spent, t!.under, t!.missing], [830000, 420000, 410000, 2]);
});

test("a long-term head over a range: behind its plan only where it got less than planned", () => {
  const x = longTerm([cell({ given: 1000000, got: 1000000, planned: 1000000, left: 1000000 }), cell({ given: 0, got: 0, paused: true, planned: 1000000, left: 1000000 }),
    cell({ given: 1000000, got: 800000, spent: 300000, planned: 1000000, left: 1500000 }), null]);
  assert.deepEqual(x, { got: 1800000, spent: 300000, left: 1500000, behind: 1000000, waiting: false }, "a move out isn't falling behind");
  assert.equal(longTerm([cell({ waiting: true })]).waiting, true);
});
