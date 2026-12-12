// Size priced by watt-peak (the default): the package prices are points on one line, so the same panels always
// cost the same, whichever size the customer started from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { packageProblems, price, sizeCurve } from "../modules/configurator-quote/engine/pricing";
import type { Catalog, Selection } from "../modules/configurator-quote/engine/types";
import { SEED_CATALOG } from "../modules/configurator-quote/seed/catalog";

const cat: Catalog = structuredClone(SEED_CATALOG);
const sel = (o: Partial<Selection> = {}): Selection => ({ requestedKw: 3, choices: {}, ...o });
const pkg = (k: string) => cat.packages.find((p) => p.key === k)!;

test("a package size costs exactly its package price", () => {
  for (const [kw, key] of [[2, "std-2kw"], [3, "std-3kw"], [5, "std-5kw"]] as const) {
    const r = price(cat, sel({ requestedKw: kw }));
    assert.equal(r.packageKey, key);
    assert.equal(r.total, pkg(key).basePrice, `${kw} kW`);
    assert.equal(r.extraPanels.amount, 0);
  }
});

test("the same panels cost the same from either side: 3 kW minus a panel = 2 kW plus a panel", () => {
  const down = price(cat, sel({ requestedKw: 3, panelCount: 5 }));
  const up = price(cat, sel({ requestedKw: 2, panelCount: 5 }));
  assert.equal(down.total, up.total);
  assert.equal(down.packageKey, up.packageKey);
  // 5 × 550 Wp sits half-way between the 2 kW (4 panels) and 3 kW (6 panels) packages
  assert.equal(down.total, (pkg("std-2kw").basePrice + pkg("std-3kw").basePrice) / 2);
});

test("more watt-peak never costs less", () => {
  let last = 0;
  for (let n = 2; n <= 20; n++) {
    const r = price(cat, sel({ requestedKw: 3, panelCount: n }));
    assert.ok(r.total >= last, `${n} panels: ${r.total} < ${last}`);
    last = r.total;
  }
});

test("another panel brand adds its difference per Wp, for the Wp actually installed", () => {
  const base = cat.options.find((o) => o.slotKey === "panels" && o.key === pkg("std-3kw").defaults.panels)!;
  const other = cat.options.find((o) => o.slotKey === "panels" && o.key !== base.key && Number(o.spec.wp) !== Number(base.spec.wp))!;
  const r = price(cat, sel({ requestedKw: 3, choices: { panels: other.key } }));
  const wpTotal = r.panelCount * Number(other.spec.wp);
  const perWp = (o: typeof base) => o.terms.find((t) => t.type === "DELTA_VS_BASELINE_SKU")!.rate / Number(o.spec.wp);
  const line = r.lines.find((l) => l.slotKey === "panels")!;
  assert.ok(Math.abs(line.amount - (perWp(other) - perWp(base)) * wpTotal) <= 1);
  assert.equal(r.basePrice, sizeCurve(cat).at(wpTotal / 1000));
});

test("the older per-panel pricing is still there as a setting", () => {
  const c = structuredClone(cat);
  c.settings.sizePricing = "PANEL";
  const r = price(c, sel({ requestedKw: 3, panelCount: 5 }));
  assert.equal(r.extraPanels.count, 1); // 2.75 kWp: the 2 kW package plus one panel
  assert.equal(r.basePrice, pkg("std-2kw").basePrice);
});

test("one standard kit: each panel more or less costs the kit panel's price + cable and installation", () => {
  const c: Catalog = structuredClone(SEED_CATALOG);
  const kit = c.packages.find((p) => p.key === "std-2kw")!;
  const panel = c.options.find((o) => o.slotKey === "panels" && o.key === kit.defaults.panels)!;
  panel.terms = [{ type: "DELTA_VS_BASELINE_SKU", rate: 13000 }];
  kit.extraPanelRate = 2000;
  c.settings.sizeAnchor = kit.key;
  const curve = sizeCurve(c);
  const wp = Number(panel.spec.wp);
  const at = (n: number) => curve.at((n * wp) / 1000);
  assert.equal(curve.points.length, 1);
  assert.equal(at(kit.baselinePanelCount), kit.basePrice);
  assert.equal(at(kit.baselinePanelCount + 1), kit.basePrice + 15000);
  assert.equal(at(kit.baselinePanelCount + 3), kit.basePrice + 45000);
  assert.equal(at(kit.baselinePanelCount - 1), kit.basePrice - 15000);
  // the same panels cost the same whichever size the customer started from
  const up = price(c, { requestedKw: 2, panelCount: 5, choices: {} });
  const down = price(c, { requestedKw: 3, panelCount: 5, choices: {} });
  assert.equal(up.basePrice, kit.basePrice + 15000);
  assert.equal(up.total, down.total);
  assert.equal(up.packageKey, kit.key);
});

test("a package whose own panel left the catalogue keeps its place on the price line", () => {
  const c: Catalog = structuredClone(SEED_CATALOG);
  c.packages = c.packages.filter((p) => p.type !== "CONFIGURABLE" || p.kwTier >= 2); // the smallest package is 2 kW
  const two = c.packages.find((p) => p.key === "std-2kw")!;
  two.defaults = { ...two.defaults, panels: "gone-panel" };
  two.kwTier = 22; // and its size was typed wrongly
  const r = price(c, { requestedKw: 3, panelCount: two.baselinePanelCount, choices: {} });
  assert.equal(r.basePrice, two.basePrice); // 4 × 550 Wp is the 2 kW package, at its own price
});

test("never fewer panels than the smallest package; asking for a package size gives the package's panels", () => {
  const c: Catalog = structuredClone(SEED_CATALOG);
  c.packages = c.packages.filter((p) => p.type !== "CONFIGURABLE" || p.kwTier >= 2);
  const two = c.packages.find((p) => p.key === "std-2kw")!;
  const low = price(c, { requestedKw: 5, panelCount: 2, choices: {} });
  assert.equal(low.panelCount, two.baselinePanelCount);
  assert.equal(low.panelFloor, two.baselinePanelCount);
  assert.ok(low.warnings.some((w) => w.code === "BELOW_MIN_SYSTEM"));
  assert.equal(low.basePrice, two.basePrice);
  const five = c.packages.find((p) => p.key === "std-5kw")!;
  five.baselinePanelCount = 9; // 9 × 550 Wp = 4.95 kWp sold as "5 kW"
  const r = price(c, { requestedKw: 5, choices: {} });
  assert.equal(r.panelCount, 9);
  assert.equal(r.basePrice, five.basePrice);
});

test("asking for a package's kW gives that package at its own price, even with fewer panels than its kWp", () => {
  const c: Catalog = structuredClone(SEED_CATALOG);
  const five = c.packages.find((p) => p.key === "std-5kw")!;
  const r = price(c, { requestedKw: 5, choices: {} });
  assert.equal(r.packageKey, five.key);
  assert.equal(r.kwTier, 5);
  assert.equal(r.basePrice, five.basePrice);
  // the customer then takes a panel off: priced by watt-peak again, below the package
  const less = price(c, { requestedKw: 5, panelCount: r.panelCount - 1, choices: {} });
  assert.ok(less.basePrice < five.basePrice);
});

test("package check finds a size typed wrongly and a missing panel", () => {
  const c: Catalog = structuredClone(SEED_CATALOG);
  assert.deepEqual(packageProblems(c), []);
  const two = c.packages.find((p) => p.key === "std-2kw")!;
  two.kwTier = 22;
  two.defaults = { ...two.defaults, panels: "gone" };
  const probs = packageProblems(c).map((x) => x.text).join(" | ");
  assert.match(probs, /not in the panel list/);
  assert.match(probs, /size 22 kW/);
});
