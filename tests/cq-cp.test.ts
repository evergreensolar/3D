// Channel partner (CP) earnings: package profit + installation, per-floor shares, answer shares (± with a
// cheaper panel), extra panels, top-up folded into the package price, and the top-up cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CP_PLAN, cpEarning, floorPart, maxTopUp, price, withTopUp, type Catalog, type CpPlan } from "../modules/configurator-quote/engine";
import { SEED_CATALOG } from "../modules/configurator-quote/seed/catalog";

const cat: Catalog = structuredClone(SEED_CATALOG);
cat.settings.sizePricing = "PANEL"; // these cases describe the older per-panel size pricing
const plan = (p: Partial<CpPlan> = {}): CpPlan => ({ ...structuredClone(DEFAULT_CP_PLAN), enabled: true, ...p });

test("3 kW package: 10% profit + ₹6,000 installation = ₹23,500", () => {
  const r = price(cat, { requestedKw: 3, choices: {} });
  assert.equal(r.basePrice, 175000);
  const e = cpEarning(cat, r, plan());
  assert.equal(e.rows[0].profit, 17500);
  assert.equal(e.rows[0].install, 6000);
  assert.equal(e.total, 23500);
});

test("a package's own rule overrides the default", () => {
  const r = price(cat, { requestedKw: 3, choices: {} });
  const e = cpEarning(cat, r, plan({ packages: { "std-3kw": { profit: { mode: "INR", value: 20000 }, install: { mode: "PCT", value: 4 } } } }));
  assert.equal(e.rows[0].profit, 20000);
  assert.equal(e.rows[0].install, 7000);
});

test("floors: G+2 and G+3 each get their own share of that floor's extra", () => {
  const r = price(cat, { requestedKw: 3, choices: {}, floors: 3 });
  assert.equal(r.extraFloors, 2);
  const perFloor = r.lines.reduce((n, l) => n + floorPart(l.parts), 0) / 2;
  const e = cpEarning(cat, r, plan({ floors: [
    { profit: { mode: "PCT", value: 10 }, install: { mode: "INR", value: 1000 } },
    { profit: { mode: "PCT", value: 20 }, install: { mode: "INR", value: 1500 } },
  ] }));
  const floors = e.rows.filter((x) => x.kind === "floor");
  assert.deepEqual(floors.map((x) => x.key), ["2", "3"]);
  assert.equal(floors[0].profit, Math.round(perFloor * 0.1));
  assert.equal(floors[1].profit, Math.round(perFloor * 0.2));
  assert.equal(floors[1].install, 1500);
  // the last rule repeats for higher floors
  const r4 = price(cat, { requestedKw: 3, choices: {}, floors: 4 });
  const e4 = cpEarning(cat, r4, plan({ floors: [{ profit: { mode: "INR", value: 500 }, install: { mode: "INR", value: 0 } }] }));
  assert.deepEqual(e4.rows.filter((x) => x.kind === "floor").map((x) => x.profit), [500, 500, 500]);
});

test("panel change: a % follows the extra, a flat ₹ can lower the profit; the package answer earns nothing extra", () => {
  const up = price(cat, { requestedKw: 3, choices: { panels: "premier620" } });
  const line = up.lines.find((l) => l.slotKey === "panels")!;
  const e = cpEarning(cat, up, plan({ options: { "panels:premier620": { profit: { mode: "PCT", value: 5 }, install: { mode: "INR", value: 0 } } } }));
  const row = e.rows.find((x) => x.key === "panels:premier620")!;
  assert.equal(row.profit, Math.round(line.amount * 0.05));
  const w = price(cat, { requestedKw: 3, choices: { panels: "waaree620" } });
  const ew = cpEarning(cat, w, plan({ options: { "panels:waaree620": { profit: { mode: "INR", value: -2000 }, install: { mode: "INR", value: 0 } } } }));
  assert.equal(ew.rows.find((x) => x.key === "panels:waaree620")!.profit, -2000);
  assert.equal(ew.profit, 17500 - 2000);
  const base = price(cat, { requestedKw: 3, choices: {} });
  const eb = cpEarning(cat, base, plan({ options: { "panels:mono550": { profit: { mode: "INR", value: 999 }, install: { mode: "INR", value: 0 } } } }));
  assert.equal(eb.rows.length, 1);
});

test("top-up: folded into the package price, all of it to the CP; capped", () => {
  const p = plan({ topUp: { allowed: true, maxPct: 10, maxInr: 15000 } });
  const r = price(withTopUp(cat, 5000), { requestedKw: 3, choices: {} });
  assert.equal(r.basePrice, 180000);
  assert.equal(r.lines.length > 0 && !r.lines.some((l) => l.slotKey === "topup"), true);
  const e = cpEarning(cat, r, p, 5000);
  assert.equal(e.packagePrice, 175000);
  assert.equal(e.rows[0].profit, 17500); // profit on the package price, not on the top-up
  assert.equal(e.topUp, 5000);
  assert.equal(e.total, 17500 + 6000 + 5000);
  assert.equal(maxTopUp(p, 175000), 15000);
  assert.equal(maxTopUp({ ...p, topUp: { allowed: true, maxPct: 5, maxInr: 0 } }, 175000), 8750);
  assert.equal(maxTopUp({ ...p, topUp: { allowed: false, maxPct: 5, maxInr: 0 } }, 175000), 0);
});

test("a discount comes out of the CP's profit when the plan says so", () => {
  const r = price(cat, { requestedKw: 3, choices: {} }, { discount: { amount: 3000, reason: "festival" } });
  assert.equal(cpEarning(cat, r, plan()).total, 23500 - 3000);
  assert.equal(cpEarning(cat, r, plan({ discountFromProfit: false })).total, 23500);
});
