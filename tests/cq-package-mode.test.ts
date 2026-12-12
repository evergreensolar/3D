// "PACKAGE" pricing: the customer's size picks one package and stays inside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { price } from "../modules/configurator-quote/engine/pricing";
import type { Catalog } from "../modules/configurator-quote/engine/types";
import { SEED_CATALOG } from "../modules/configurator-quote/seed/catalog";

function setup() {
  const c: Catalog = structuredClone(SEED_CATALOG);
  c.settings.sizePricing = "PACKAGE";
  const pkg = c.packages.find((p) => p.key === "std-3kw")!;
  pkg.extraPanelRate = 2000;
  c.settings.panelLimits = { [pkg.key]: { less: 1, more: 1 } };
  const panel = c.options.find((o) => o.slotKey === "panels" && o.key === pkg.defaults.panels)!;
  return { c, pkg, panel, unit: Number(panel.terms.find((t) => t.type === "DELTA_VS_BASELINE_SKU")?.rate ?? 0), wp: Number(panel.spec.wp) };
}

test("the package size costs the package price and reports its panel range", () => {
  const { c, pkg } = setup();
  const r = price(c, { requestedKw: 3, choices: {} });
  assert.equal(r.packageKey, pkg.key);
  assert.equal(r.panelCount, pkg.baselinePanelCount);
  assert.equal(r.total, pkg.basePrice);
  assert.deepEqual([r.panelRange?.min, r.panelRange?.max], [pkg.baselinePanelCount - 1, pkg.baselinePanelCount + 1]);
});

test("one panel more or fewer: the panel's price and the cable + installation amount", () => {
  const { c, pkg, unit } = setup();
  const up = price(c, { requestedKw: 3, panelCount: pkg.baselinePanelCount + 1, choices: {} });
  const down = price(c, { requestedKw: 3, panelCount: pkg.baselinePanelCount - 1, choices: {} });
  assert.equal(up.packageKey, pkg.key);
  assert.equal(up.extraPanels.amount, 2000);
  assert.equal(down.extraPanels.amount, -2000);
  const panelLine = (r: typeof up) => r.lines.find((l) => l.slotKey === "panels")!.amount;
  assert.equal(panelLine(up), unit);
  assert.equal(panelLine(down), -unit);
});

test("past the package's limits the quote moves to the package that allows the count, with a notice", () => {
  const { c, pkg } = setup();
  const up = price(c, { requestedKw: 3, panelCount: pkg.baselinePanelCount + 2, choices: {} }); // 8 panels → 4 kW package
  assert.equal(up.panelCount, pkg.baselinePanelCount + 2);
  assert.equal(up.kwTier, 4);
  const w = up.warnings.find((x) => x.code === "PACKAGE_SHIFT");
  assert.ok(w);
  assert.deepEqual([w!.vars?.from, w!.vars?.to], [3, 4]);
  const down = price(c, { requestedKw: 3, panelCount: pkg.baselinePanelCount - 2, choices: {} }); // 4 panels → 2 kW package
  assert.equal(down.kwTier, 2);
  assert.ok(down.warnings.some((x) => x.code === "PACKAGE_SHIFT"));
  // no package allows it: held at the limit with the old message
  const top = c.packages.filter((p) => p.type === "CONFIGURABLE").sort((a, b) => b.kwTier - a.kwTier)[0];
  const huge = price(c, { requestedKw: top.kwTier, panelCount: top.baselinePanelCount + 5, choices: {} });
  assert.ok(huge.warnings.some((x) => x.code === "PACKAGE_PANEL_MAX"));
});

test("a bigger panel comes in fewer pieces for the same watt-peak, with no installation change", () => {
  const { c, pkg, wp } = setup();
  const big = c.options.filter((o) => o.slotKey === "panels" && Number(o.spec.wp) >= wp * 1.1).sort((a, b) => Number(a.spec.wp) - Number(b.spec.wp))[0];
  assert.ok(big, "the seed has a bigger panel");
  const r = price(c, { requestedKw: 3, choices: { panels: big.key } });
  assert.equal(r.panelOptionKey, big.key);
  assert.ok(r.panelCount < pkg.baselinePanelCount);
  assert.ok(Math.abs(r.dcKwp * 1000 - pkg.baselinePanelCount * wp) < Number(big.spec.wp));
  assert.equal(r.extraPanels.amount, 0);
});

test("an extra typed in for one package is what the customer pays on that package only", () => {
  const { c, pkg } = setup();
  const opt = c.options.find((o) => o.slotKey === "earthing" && o.key === "copper")!;
  opt.spec = { ...opt.spec, extraByPkg: { [pkg.key]: 12345 } };
  const r = price(c, { requestedKw: 3, choices: { earthing: "copper" } });
  assert.equal(r.lines.find((l) => l.slotKey === "earthing")!.amount, 12345);
  const other = price(c, { requestedKw: 5, choices: { earthing: "copper" } });
  assert.equal(other.lines.find((l) => l.slotKey === "earthing")!.amount, 15000);
});

test("a building height amount typed in for the package is the whole extra for that height", () => {
  const { c, pkg } = setup();
  c.settings.floorExtra = { [pkg.key]: { "3": 30000 } };
  const base = price(c, { requestedKw: 3, floors: pkg.includedFloors, choices: {} });
  const g3 = price(c, { requestedKw: 3, floors: 3, choices: {} });
  assert.equal(g3.total - base.total, 30000);
  assert.equal(g3.cableM, base.cableM);
  // a height without a typed amount keeps the per-floor rates
  const g2 = price(c, { requestedKw: 3, floors: 2, choices: {} });
  assert.ok(g2.total > base.total && g2.total - base.total !== 30000);
  assert.ok(g2.cableM > base.cableM);
});

test("automatic inverter: the one nearest to the DC size, in the same brand; the package keeps its own", () => {
  const { c, pkg } = setup();
  const own = price(c, { requestedKw: 3, choices: {} });
  assert.equal(own.choices.inverter, pkg.defaults.inverter); // 3.3 kWp on the package's 3 kW inverter
  assert.equal(own.lines.find((l) => l.slotKey === "inverter")!.amount, 0);
  const seven = price(c, { requestedKw: 3, panelCount: 7, choices: {} }); // 3.85 kWp → 4 kW, not 3.6 kW
  assert.equal(seven.inverter?.acKw, 4);
  assert.equal(seven.inverter?.auto, true);
  const fam = (k: string) => { const o = c.options.find((x) => x.slotKey === "inverter" && x.key === k)!; return String(o.spec.family ?? o.brandKey ?? ""); };
  assert.equal(fam(seven.choices.inverter), fam(pkg.defaults.inverter));
  c.settings.inverterRule = "SMALLEST";
  assert.equal(price(c, { requestedKw: 3, panelCount: 7, choices: {} }).inverter?.acKw, 3.6);
});
