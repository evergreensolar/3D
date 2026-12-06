import { test } from "node:test";
import assert from "node:assert/strict";
import { computeFinance, DEFAULT_FINANCE } from "../lib/finance/model";

const months = Array(12).fill(400); // 4,800 units a year

test("bill savings without consumption: every unit at the tariff", () => {
  const r = computeFinance({ ...DEFAULT_FINANCE, tariff: 8, tariffEscalationPct: 0, degradationPct: 0, years: 25 }, 3.69, months);
  assert.equal(r.firstYearUnits, 4800);
  assert.equal(r.firstYearSaving, 38400);
  assert.equal(r.monthlySaving, 3200);
  assert.equal(r.totalSaving, 38400 * 25);
  assert.equal(r.offsetPct, null);
  assert.ok(r.co2TonnesYear > 3 && r.co2TonnesYear < 4);
});

test("bill savings with consumption and net metering surplus", () => {
  const r = computeFinance({ ...DEFAULT_FINANCE, tariff: 8, tariffEscalationPct: 0, degradationPct: 0, monthlyUnits: 300, exportRate: 2, years: 25 }, 3.69, months);
  assert.equal(r.offsetPct, 133.3);
  assert.equal(r.billNow, 2400);
  assert.equal(r.surplusUnits, 1200);
  // whole bill saved plus 1,200 surplus units at ₹2
  assert.equal(r.firstYearSaving, 3600 * 8 + 1200 * 2);
  const partial = computeFinance({ ...DEFAULT_FINANCE, tariff: 8, tariffEscalationPct: 3, monthlyUnits: 600 }, 3.69, months);
  assert.equal(partial.billAfter, Math.round((7200 - 4800) * 8 / 12));
  assert.ok(partial.years[24].saving > partial.years[0].saving, "tariff rise grows the saving");
});
