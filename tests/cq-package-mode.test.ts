// "PACKAGE" pricing: the customer's size picks one package and stays inside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { price, packageKwp, packageSize, packageProblems } from "../modules/configurator-quote/engine/pricing";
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
  // the 2 kW package allows no extra panel here, so one panel fewer stays in the 3 kW package
  const two = c.packages.find((p) => p.key === "std-2kw")!;
  c.settings.panelLimits = { ...c.settings.panelLimits, [two.key]: { less: 1, more: 0 } };
  c.settings.panelCredit = true; // money off for fewer panels only when switched on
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

test("one panel count has one price, whichever size was asked first", () => {
  const { c } = setup();
  for (const n of [4, 5, 6, 7, 8, 9, 10]) {
    const totals = new Set([2, 3, 4, 5].map((kw) => { const r = price(c, { requestedKw: kw, panelCount: n, choices: {} }); return `${r.packageKey}:${r.total}`; }));
    assert.equal(totals.size, 1, `${n} panels: ${[...totals].join(" / ")}`);
  }
  // between two packages (one panel above one, one below the next) the smaller package with a panel added
  const pk = (k: string) => c.packages.find((p) => p.key === k)!;
  const five = price(c, { requestedKw: 3, panelCount: pk("std-2kw").baselinePanelCount + 1, choices: {} });
  assert.equal(five.packageKey, "std-2kw");
});

test("a package size typed wrong (22 for 2.2) is read from its panels, so its panel counts stay open", () => {
  const { c } = setup();
  const two = c.packages.find((p) => p.key === "std-2kw")!;
  const kwp = Math.round(packageKwp(c, two) * 100) / 100;
  two.kwTier = 22;
  assert.equal(packageSize(c, two), kwp);
  const r = price(c, { requestedKw: 3, panelCount: two.baselinePanelCount, choices: {} });
  assert.equal(r.packageKey, two.key);
  assert.equal(r.panelCount, two.baselinePanelCount);
  assert.equal(r.kwTier, kwp);
  assert.equal(price(c, { requestedKw: kwp, choices: {} }).packageKey, two.key);
});

test("another panel is counted for the watt-peak the package really has (9 × 550 for 5 kW → 8 × 620)", () => {
  const { c } = setup();
  const five = c.packages.find((p) => p.key === "std-5kw")!;
  const own = c.options.find((o) => o.slotKey === "panels" && o.key === five.defaults.panels)!;
  own.spec.wp = 550; five.baselinePanelCount = 9;
  const big = c.options.find((o) => o.slotKey === "panels" && o.key !== own.key && Number(o.spec.wp) >= 600 && Number(o.spec.wp) <= 620)!;
  big.spec.wp = 620;
  assert.equal(price(c, { requestedKw: 5, choices: {} }).panelCount, 9);
  const r = price(c, { requestedKw: 5, choices: { panels: big.key } });
  assert.equal(r.panelCount, 8);
  assert.equal(r.packageKey, five.key);
  for (const mode of ["WP", "PANEL"] as const) {
    c.settings.sizePricing = mode;
    assert.equal(price(c, { requestedKw: 5, choices: { panels: big.key } }).panelCount, 8, mode);
  }
});

test("another panel's count is the one nearest the package's watt-peak (5 kW of 9 × 550 with 615 Wp → 8 panels)", () => {
  const { c } = setup();
  const five = c.packages.find((p) => p.key === "std-5kw")!;
  c.options.find((o) => o.slotKey === "panels" && o.key === five.defaults.panels)!.spec.wp = 550;
  five.baselinePanelCount = 9;
  const other = c.options.find((o) => o.slotKey === "panels" && o.key !== five.defaults.panels && Number(o.spec.wp) >= 600)!;
  other.spec.wp = 615;
  for (const mode of ["PACKAGE", "WP", "PANEL"] as const) {
    c.settings.sizePricing = mode;
    assert.equal(price(c, { requestedKw: 5, choices: { panels: other.key } }).panelCount, 8, mode);
  }
});

test("a panel of the package's own watt-peak from another brand gets the package's own count", () => {
  const { c } = setup();
  for (const pk of c.packages.filter((p) => p.type === "CONFIGURABLE")) {
    const own = c.options.find((o) => o.slotKey === "panels" && o.key === pk.defaults.panels)!;
    const twin = c.options.find((o) => o.slotKey === "panels" && o.key !== own.key && Number(o.spec.wp) === Number(own.spec.wp));
    if (!twin) continue;
    assert.equal(price(c, { requestedKw: pk.kwTier, choices: { panels: twin.key } }).panelCount, pk.baselinePanelCount, pk.key);
  }
});

test("the smallest system allows the count nearest its watt-peak with another panel (4 × 615 package → 4 × 550)", () => {
  const { c } = setup();
  const own = (k: string) => c.options.find((o) => o.slotKey === "panels" && o.key === c.packages.find((p) => p.key === k)!.defaults.panels)!;
  const smallest = c.packages.filter((p) => p.type === "CONFIGURABLE").sort((a, b) => a.kwTier - b.kwTier)[0];
  const ownPanel = own(smallest.key);
  const other = c.options.find((o) => o.slotKey === "panels" && o.key !== ownPanel.key)!;
  ownPanel.spec.wp = 615; other.spec.wp = 550;
  const small = c.packages.filter((p) => p.type === "CONFIGURABLE");
  for (const p of small) if (p.key !== smallest.key) p.baselinePanelCount = Math.max(p.baselinePanelCount, 6);
  smallest.baselinePanelCount = 4;
  const r = price(c, { requestedKw: smallest.kwTier, panelCount: 4, choices: { panels: other.key } });
  assert.equal(r.panelCount, 4);
  assert.ok(!r.warnings.some((w) => w.code === "BELOW_MIN_SYSTEM"));
  const three = price(c, { requestedKw: smallest.kwTier, panelCount: 3, choices: { panels: other.key } });
  assert.equal(three.panelCount, 4);
  assert.ok(three.warnings.some((w) => w.code === "BELOW_MIN_SYSTEM"));
});

test("the package price is the least a package costs: a cheaper or smaller panel or fewer panels take nothing off", () => {
  const { c, pkg } = setup();
  const own = c.options.find((o) => o.slotKey === "panels" && o.key === pkg.defaults.panels)!;
  const ownRate = Number(own.terms.find((t) => t.type === "DELTA_VS_BASELINE_SKU")!.rate);
  const cheap = c.options.find((o) => o.slotKey === "panels" && o.key !== own.key)!;
  cheap.spec.wp = Number(own.spec.wp);
  cheap.terms = [{ type: "DELTA_VS_BASELINE_SKU", rate: ownRate - 3000 }];
  const dear = c.options.find((o) => o.slotKey === "panels" && o.key !== own.key && o.key !== cheap.key)!;
  dear.spec.wp = Number(own.spec.wp);
  dear.terms = [{ type: "DELTA_VS_BASELINE_SKU", rate: ownRate + 1000 }];
  const two = c.packages.find((p) => p.key === "std-2kw")!;
  c.settings.panelLimits = { ...c.settings.panelLimits, [two.key]: { less: 1, more: 0 } };
  assert.equal(price(c, { requestedKw: 3, choices: { panels: cheap.key } }).total, pkg.basePrice);
  assert.equal(price(c, { requestedKw: 3, choices: { panels: dear.key } }).total, pkg.basePrice + 1000 * pkg.baselinePanelCount);
  const fewer = price(c, { requestedKw: 3, panelCount: pkg.baselinePanelCount - 1, choices: {} });
  assert.equal(fewer.packageKey, pkg.key);
  assert.equal(fewer.total, pkg.basePrice);
  c.settings.panelCredit = true;
  assert.equal(price(c, { requestedKw: 3, choices: { panels: cheap.key } }).total, pkg.basePrice - 3000 * pkg.baselinePanelCount);
});

test("a package on another panel than the rest is flagged with the panel to use", () => {
  const { c } = setup();
  const two = c.packages.find((p) => p.key === "std-2kw")!;
  const common = two.defaults.panels;
  const other = c.options.find((o) => o.slotKey === "panels" && o.key !== common)!;
  two.defaults.panels = other.key;
  const probs = packageProblems(c).filter((x) => x.fixPanel);
  assert.deepEqual(probs.map((x) => [x.key, x.fixPanel]), [[two.key, common]]);
});
