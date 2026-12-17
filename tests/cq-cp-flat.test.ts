// The flat channel-partner plan: 5% of every kit (installation and everything included), 5% on panels (a better
// panel, more panels), 15% on every other upgrade (G+2, lightning arrester, …), and the CP's own profit on top,
// which the customer pays plus GST.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FLAT_CP_PLAN, cpEarning, cpGroupOf, gstOf, price, topUpGross, topUpProfit, withTopUp, type Catalog, type CpPlan } from "../modules/configurator-quote/engine";
import { SEED_CATALOG } from "../modules/configurator-quote/seed/catalog";

const cat: Catalog = structuredClone(SEED_CATALOG);
const plan: CpPlan = structuredClone(FLAT_CP_PLAN);
const sum = (e: ReturnType<typeof cpEarning>, g: string) => e.rows.filter((r) => cpGroupOf(r) === g).reduce((n, r) => n + r.profit + r.install, 0);

test("kit: 5% of the package price, nothing else for installation", () => {
  const r = price(cat, { requestedKw: 3, choices: {} });
  const e = cpEarning(cat, r, plan);
  assert.equal(e.rows[0].kind, "package");
  assert.equal(e.rows[0].profit, Math.round(e.packagePrice * 0.05));
  assert.equal(e.install, 0);
  assert.equal(e.companyPrice, r.total);
});

test("upsell: G+2 and a better lightning arrester earn 15% of what they add; a better panel 5%", () => {
  const base = price(cat, { requestedKw: 3, choices: {} });
  const up = price(cat, { requestedKw: 3, choices: { la: "ese", panels: "premier620" }, floors: base.floors + 1 });
  const e = cpEarning(cat, up, plan);
  const floor = e.rows.find((r) => r.kind === "floor")!;
  assert.ok(floor.base > 0);
  assert.equal(floor.profit, Math.round(floor.base * 0.15));
  assert.equal(cpGroupOf(floor), "upsell");
  const la = e.rows.find((r) => r.key === "la:ese")!;
  assert.ok(la && la.base > 0);
  assert.equal(la.profit, Math.round(la.base * 0.15));
  assert.equal(cpGroupOf(la), "upsell");
  const panel = e.rows.find((r) => r.key.startsWith("panels:premier620"));
  if (panel && panel.base) { assert.equal(panel.profit, Math.round(panel.base * 0.05)); assert.equal(cpGroupOf(panel), "panels"); }
  assert.ok(sum(e, "upsell") > 0);
});

test("an answer's own rule still wins over the flat 15%", () => {
  const up = price(cat, { requestedKw: 3, choices: { la: "ese" } });
  const e = cpEarning(cat, up, { ...plan, options: { "la:ese": { profit: { mode: "INR", value: 1234 }, install: { mode: "INR", value: 0 } } } });
  assert.equal(e.rows.find((r) => r.key === "la:ese")!.profit, 1234);
});

test("own profit ₹20,000 + GST: the customer pays ₹20,000 + 8.9%; the CP earns ₹20,000 of it", () => {
  const before = price(cat, { requestedKw: 3, choices: {} });
  const g = gstOf(before);
  assert.deepEqual(g, { pct: 8.9, pricesIncludeGst: true });
  const gross = topUpGross(plan, g, 20000);
  assert.equal(gross, 21780);
  assert.equal(topUpProfit(plan, g, gross), 20000);
  const after = price(withTopUp(cat, gross), { requestedKw: 3, choices: {} });
  assert.equal(after.total, before.total + 21780);
  const e = cpEarning(cat, after, plan, gross);
  assert.equal(e.companyPrice, before.total);
  assert.equal(e.topUpProfit, 20000);
  assert.equal(e.total, e.profit + e.install + 20000);
  // what the CP pays the company is the same with or without their own profit
  const e0 = cpEarning(cat, before, plan);
  assert.equal(e.companyPrice - (e.profit + e.install), e0.companyPrice - (e0.profit + e0.install));
});

test("no GST on the own profit when the plan does not add it, or when prices are before GST", () => {
  const r = price(cat, { requestedKw: 3, choices: {} });
  assert.equal(topUpGross({ ...plan, topUp: { ...plan.topUp, plusGst: false } }, gstOf(r), 20000), 20000);
  assert.equal(topUpGross(plan, { pct: 8.9, pricesIncludeGst: false }, 20000), 20000);
});

test("rounding: the CP's own profit comes back exactly for any whole amount", () => {
  const g = { pct: 8.9, pricesIncludeGst: true };
  for (const n of [1, 7, 999, 12345, 20000, 33333, 99999]) assert.equal(topUpProfit(plan, g, topUpGross(plan, g, n)), n);
});
