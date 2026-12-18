// Pricing engine of the 3D Configurator Quotation module (modules/configurator-quote/engine).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  price, parseCapacity, inr, inrSigned, roundRupee, groupIndian, subsidyFor, subsidyBreakdown, financeFor, emi, buildBom, diffResults, recommend,
  applyPreset, checkDesigns, type Catalog, type Selection,
} from "../modules/configurator-quote/engine";
import { SEED_CATALOG, SEED_RECOMMEND_RULES } from "../modules/configurator-quote/seed/catalog";
import { selectionSchema, createQuoteSchema } from "../modules/configurator-quote/server/schema";
import { p90Factor } from "../lib/energy/losschain";

const cat: Catalog = structuredClone(SEED_CATALOG);
cat.settings.sizePricing = "PANEL"; // these cases describe the older per-panel size pricing; by watt-peak is tested in cq-size-wp.test.ts
cat.settings.inverterRule = "SMALLEST"; // …and the older inverter rule (smallest one allowed); nearest-to-DC is tested in cq-package-mode.test.ts
const sel = (s: Partial<Selection> = {}): Selection => ({ requestedKw: 3, choices: {}, ...s });
const line = (r: ReturnType<typeof price>, slot: string) => r.lines.find((l) => l.slotKey === slot)!;

// ------------------------------------------------------------------ base package

test("3 kW base package: ₹1,75,000 with 6 × 550 Wp (3.30 kWp), 3 kW inverter, every line ₹0", () => {
  const r = price(cat, sel());
  assert.equal(r.packageKey, "std-3kw");
  assert.equal(r.panelCount, 6);
  assert.equal(r.dcKwp, 3.3);
  assert.equal(r.choices.inverter, "std-3k");
  assert.equal(r.inverter?.ratio, 1.1);
  assert.equal(r.total, 175000);
  assert.ok(r.lines.every((l) => l.amount === 0), "baseline lines are all included");
  assert.equal(r.extraPanels.amount, 0);
  assert.equal(r.valid, true);
  assert.equal(inr(r.total), "₹1,75,000");
});

test("tiers: 2, 5, 10 kW pick their own package; in-between sizes use the tier below + per-panel marginal", () => {
  assert.equal(price(cat, sel({ requestedKw: 2 })).total, 125000);
  assert.equal(price(cat, sel({ requestedKw: 5 })).total, 265000);
  const ten = price(cat, sel({ requestedKw: 10 }));
  assert.equal(ten.panelCount, 19);
  assert.equal(ten.choices.inverter, "std-10k-3p");
  assert.equal(ten.total, 495000);
  // 2.5 kW → 5 panels (2.75 kWp) → 2 kW tier (4 panels) + 1 panel: ₹10,000 panel + ₹1,500 BOS (5 panels still fit the
  // 6-panel structure design, so no structure change),
  // and 2.75 / 2.0 = 1.375 > 1.2 → the inverter steps 2 kW → 3 kW (+₹6,000)
  const r = price(cat, sel({ requestedKw: 2.5 }));
  assert.equal(r.packageKey, "std-2kw");
  assert.equal(r.panelCount, 5);
  assert.equal(r.choices.inverter, "std-3k");
  assert.equal(r.total, 125000 + 10000 + 1500 + 6000);
});

// ------------------------------------------------------------------ panel upgrades (DELTA_VS_BASELINE_SKU)

test("Premier 620 Wp × 5 is +₹10,000 and shows the quantity × rate parts", () => {
  const r = price(cat, sel({ choices: { panels: "premier620" } }));
  assert.equal(r.panelCount, 5);
  assert.equal(r.dcKwp, 3.1);
  assert.equal(r.total - 175000, 10000);
  const l = line(r, "panels");
  assert.equal(l.amount, 5 * 14300 - 6 * 10000);
  assert.deepEqual(l.parts.map((p) => [p.side, p.qty, p.rate]), [["selected", 5, 14300], ["included", 6, 10000]]);
  assert.equal(line(r, "structure").amount, 0, "5 panels still use the 6-panel structure design");
  assert.equal(r.extraPanels.amount, -1500);
});

test("Waaree 620 Wp × 5 is +₹22,000", () => {
  assert.equal(price(cat, sel({ choices: { panels: "waaree620" } })).total - 175000, 22000);
});

test("6 × 620 Wp = 3.72 kWp → inverter auto-steps to 3.6 kW (+₹1,000)", () => {
  const r = price(cat, sel({ choices: { panels: "premier620" }, panelCount: 6 }));
  assert.equal(r.dcKwp, 3.72);
  assert.equal(r.choices.inverter, "std-3.6k");
  assert.equal(r.inverter?.auto, true);
  assert.equal(line(r, "inverter").amount, 1000);
  assert.equal(r.optionStatus.inverter["std-3.6k"], "RECOMMENDED");
});

// ------------------------------------------------------------------ panel count → kW → tier

test("adding panels moves the system to a bigger tier and the price follows", () => {
  const r = price(cat, sel({ panelCount: 10 }));
  assert.equal(r.dcKwp, 5.5);
  assert.equal(r.kwTier, 5);
  assert.equal(r.total, 265000);
  const eight = price(cat, sel({ panelCount: 8 }));
  assert.equal(eight.kwTier, 4);
  assert.equal(eight.choices.inverter, "std-4k");
  assert.equal(eight.total, 220000);
  // 7 panels (3.85 kWp) stays on the 3 kW tier: +1 panel (₹10,000 + ₹1,500 BOS); the structure moves to the 10-panel
  // design (₹30,000 − ₹18,000 = +₹12,000); the 3 kW inverter is too small → 3.6 kW (+₹1,000)
  const seven = price(cat, sel({ panelCount: 7 }));
  assert.equal(seven.kwTier, 3);
  assert.equal(seven.choices.inverter, "std-3.6k");
  assert.equal(seven.total, 175000 + 11500 + 12000 + 1000);
});

test("removing panels makes it cheaper; panel limits are enforced with a warning", () => {
  assert.ok(price(cat, sel({ panelCount: 5 })).total < 175000);
  const r = price(cat, sel({ panelCount: 500 }));
  assert.equal(r.panelCount, cat.settings.maxPanels);
  assert.ok(r.warnings.some((w) => w.code === "PANELS_OUT_OF_RANGE"));
});

test("min/max kW are enforced", () => {
  const r = price(cat, sel({ requestedKw: 25 }));
  assert.equal(r.valid, false);
  assert.ok(r.warnings.some((w) => w.code === "KW_OUT_OF_RANGE" && w.severity === "error"));
  assert.equal(price(cat, sel({ requestedKw: 0.2 })).valid, false);
});

// ------------------------------------------------------------------ inverter auto-suggest boundaries

test("inverter: DC/AC exactly at the band edge stays, just above steps up", () => {
  const c = structuredClone(cat);
  // 6 × 600 Wp = 3.6 kWp → 3.6 / 3.0 = 1.20 (edge, keep 3 kW)
  c.options.push({ ...c.options.find((o) => o.key === "mono550")!, key: "p600", spec: { wp: 600, areaM2: 2.7, dcr: true } });
  const edge = price(c, sel({ choices: { panels: "p600" }, panelCount: 6 }));
  assert.equal(edge.inverter?.ratio, 1.2);
  assert.equal(edge.choices.inverter, "std-3k");
  // 6 × 610 Wp = 3.66 → 1.22 > 1.20 → 3.6 kW
  c.options.push({ ...c.options.find((o) => o.key === "mono550")!, key: "p610", spec: { wp: 610, areaM2: 2.7, dcr: true } });
  assert.equal(price(c, sel({ choices: { panels: "p610" }, panelCount: 6 })).choices.inverter, "std-3.6k");
});

test("inverter: three-phase above the threshold, family kept, manual choice warns when too small", () => {
  const r = price(cat, sel({ requestedKw: 6.5 }));
  assert.equal(r.inverter?.requiredPhase, 3);
  assert.equal(r.inverter?.phase, 3);
  // premium family stays premium when panels change
  const prem = price(cat, sel({ choices: { inverter: "prem-3k" }, panelCount: 7 }));
  assert.equal(prem.choices.inverter, "prem-3.6k");
  // manual 2 kW on 3.3 kWp → too small warning, but allowed
  const man = price(cat, sel({ choices: { inverter: "std-2k" }, inverterMode: "MANUAL" }));
  assert.equal(man.choices.inverter, "std-2k");
  assert.ok(man.warnings.some((w) => w.code === "INVERTER_TOO_SMALL"));
  // single-phase supply on a 7 kW system
  assert.ok(price(cat, sel({ requestedKw: 7, phase: 1 })).warnings.some((w) => w.code === "SUPPLY_PHASE"));
});

// ------------------------------------------------------------------ structure, walkway, floors, earthing

test("high-rise is a per-panel rate difference: +₹15,000 at 6 panels, scales with panels", () => {
  const r = price(cat, sel({ choices: { structure: "highrise" }, roofType: "RCC" }));
  assert.equal(line(r, "structure").amount, 15000);
  assert.equal(line(r, "structure").facts?.steelKg, 84);
  const ten = price(cat, sel({ choices: { structure: "highrise" }, panelCount: 10 }));
  assert.equal(line(ten, "structure").amount, (5500 - 3000) * 10);
});

test("lighter tin-shed mount gives a negative delta (you save ₹4,500)", () => {
  const r = price(cat, sel({ roofType: "TIN_SHED", choices: { structure: "tin_rail" } }));
  assert.equal(line(r, "structure").amount, -4500);
  assert.equal(r.total, 175000 - 4500);
});

test("roof type rules: low-rise is not allowed on a tin shed and is replaced; high-rise hidden there", () => {
  const r = price(cat, sel({ roofType: "TIN_SHED" }));
  assert.equal(r.optionStatus.structure.lowrise, "INCOMPATIBLE");
  assert.equal(r.optionStatus.structure.highrise, "HIDDEN");
  assert.equal(r.choices.structure, "tin_rail");
  const rcc = price(cat, sel({ roofType: "RCC", floors: 1, choices: { structure: "highrise" } }));
  assert.equal(rcc.optionStatus.structure.highrise, "NOT_NEEDED", "1-floor RCC roof does not need high-rise");
  const forced = price(cat, sel({ roofType: "RCC", choices: { structure: "tin_rail" } }));
  assert.equal(forced.choices.structure, "lowrise");
  assert.ok(forced.warnings.some((w) => w.code === "OPTION_RESET" && w.slotKey === "structure"));
});

test("walkway ≈ ₹15,000 at 3 kW (per panel) on a tin shed, cheaper with fewer panels, none on RCC", () => {
  const rcc = price(cat, sel({ roofType: "RCC", choices: { walkway: "walkway" } }));
  const tin = price(cat, sel({ roofType: "TIN_SHED", choices: { walkway: "walkway" } }));
  assert.equal(line(rcc, "walkway").amount, 0);
  assert.equal(line(tin, "walkway").amount, 15000);
  assert.equal(line(price(cat, sel({ requestedKw: 2, roofType: "TIN_SHED", choices: { walkway: "walkway" } })), "walkway").amount, 10000);
});

test("each floor above G+1 adds ₹15,000 (₹13,200 work + 4 m × ₹450 cable)", () => {
  const g1 = price(cat, sel({ floors: 1 }));
  const g2 = price(cat, sel({ floors: 2 }));
  const g3 = price(cat, sel({ floors: 3 }));
  assert.equal(g2.total - g1.total, 15000);
  assert.equal(g3.total - g1.total, 30000);
  assert.equal(g3.cableM, 33);
  assert.equal(line(g2, "building").amount, 13200);
  assert.equal(line(g2, "dc_cable").amount, 800);
  assert.equal(line(g2, "ac_cable").amount, 1000);
  // ground-floor house: shorter cable is a small saving, no building charge
  assert.ok(price(cat, sel({ floors: 0 })).total < 175000);
});

test("copper earthing adds the admin-entered FIXED amount", () => {
  const r = price(cat, sel({ choices: { earthing: "copper" } }));
  assert.equal(line(r, "earthing").amount, 15000);
});

// ------------------------------------------------------------------ discount, rounding, tamper, GST

test("rounding: whole rupees, symmetric for savings, lines add up to the total", () => {
  assert.equal(roundRupee(0.5), 1);
  assert.equal(roundRupee(-0.5), -1);
  assert.equal(roundRupee(-0.4), 0);
  assert.equal(Object.is(roundRupee(-0.2), -0), false);
  const c = structuredClone(cat);
  c.options.find((o) => o.key === "walkway")!.terms = [{ type: "PER_KW", rate: 4999.7 }];
  const r = price(c, sel({ choices: { walkway: "walkway" } }));
  assert.equal(line(r, "walkway").amount, Math.round(4999.7 * 3.3));
  assert.equal(r.total, r.basePrice + r.lines.reduce((n, l) => n + l.amount, 0) + r.extraPanels.amount);
  assert.equal(groupIndian(12345678), "1,23,45,678");
  assert.equal(inrSigned(-4500), "−₹4,500");
  assert.equal(inrSigned(7000), "+₹7,000");
  assert.equal(inr(175000, { bengaliDigits: true }), "₹১,৭৫,০০০");
});

test("client tampering: price-like fields in the selection are ignored", () => {
  const forged = { ...sel({ choices: { panels: "waaree620" } }), total: 1, basePrice: 1, lines: [], price: 1 } as unknown as Selection;
  const r = price(cat, forged);
  assert.equal(r.total, 197000);
  // unknown option keys fall back to the package default
  const junk = price(cat, sel({ choices: { panels: "free-panel", structure: "<script>" } }));
  assert.equal(junk.total, 175000);
});

test("discount is capped at the subtotal and reduces the total", () => {
  const r = price(cat, sel(), { discount: { amount: 5000, reason: "festival" } });
  assert.equal(r.total, 170000);
  assert.equal(price(cat, sel(), { discount: { amount: 9e9, reason: "x" } }).total, 0);
});

test("GST: inclusive catalogue → exclusive shown; exclusive catalogue → GST added", () => {
  const r = price(cat, sel());
  assert.equal(r.tax.inclusive, 175000);
  assert.equal(r.tax.exclusive, Math.round(175000 / 1.089));
  const c = structuredClone(cat);
  c.settings.pricesIncludeGst = false;
  const ex = price(c, sel());
  assert.equal(ex.tax.exclusive, 175000);
  assert.equal(ex.tax.inclusive, Math.round(175000 * 1.089));
});

// ------------------------------------------------------------------ fixed kit

test("fixed kit: locked slots ignore the customer's choices; site-dependent slots still price", () => {
  const r = price(cat, sel({ packageKey: "reliance-kit-3.6", panelCount: 9, choices: { panels: "waaree620", inverter: "prem-5k", floors: "x", structure: "highrise" } }));
  assert.equal(r.packageType, "FIXED_KIT");
  assert.equal(r.panelCount, 5);
  assert.equal(r.choices.panels, "reliance720");
  assert.equal(r.choices.inverter, "reliance-3.6k");
  assert.equal(line(r, "panels").locked, true);
  assert.equal(r.total, 190000 + (33000 - 18000) + 2500, "high-rise 6-panel design instead of low-rise, plus its compulsory 3 m LA extender");
  // kit options are hidden in configurable packages
  assert.equal(price(cat, sel()).optionStatus.panels.reliance720, "HIDDEN");
});

// ------------------------------------------------------------------ roof area guard-rail

test("warns when the panels need more roof area than available", () => {
  assert.ok(price(cat, sel({ roofAreaM2: 10 })).warnings.some((w) => w.code === "ROOF_AREA"));
  assert.ok(!price(cat, sel({ roofAreaM2: 100 })).warnings.some((w) => w.code === "ROOF_AREA"));
});

// ------------------------------------------------------------------ capacity parsing

test("capacity parsing: English, Bengali digits and words, watts", () => {
  const ok = (s: string, kw: number) => assert.deepEqual(parseCapacity(s, { minKw: 1, maxKw: 10 }), { ok: true, kw }, s);
  ok("2", 2); ok("2 kw", 2); ok("2kW", 2); ok(" 2.5 KW ", 2.5); ok("3 kilowatt", 3); ok("3000 W", 3); ok("3000", 3);
  ok("২ কিলোওয়াট", 2); ok("২.৫ কিঃওঃ", 2.5); ok("৩ কেডব্লিউ", 3); ok("৪", 4); ok("২,৫ কিলোওয়াট", 2.5);
  ok("৫ কিলোওয়াট", 5); // য + nukta form
  assert.equal((parseCapacity("", { minKw: 1, maxKw: 10 }) as { error: string }).error, "EMPTY");
  assert.equal((parseCapacity("abc", { minKw: 1, maxKw: 10 }) as { error: string }).error, "NOT_A_NUMBER");
  assert.equal((parseCapacity("6 panels", { minKw: 1, maxKw: 10 }) as { error: string }).error, "NOT_A_NUMBER");
  assert.equal((parseCapacity("25 kw", { minKw: 1, maxKw: 10 }) as { error: string }).error, "TOO_LARGE");
  assert.equal((parseCapacity("0.5", { minKw: 1, maxKw: 10 }) as { error: string }).error, "TOO_SMALL");
});

// ------------------------------------------------------------------ subsidy, savings, EMI

test("PM Surya Ghar slabs: pro-rata, capped; DCR required", () => {
  const s = cat.settings.subsidy;
  assert.equal(subsidyFor(1, s), 30000);
  assert.equal(subsidyFor(2, s), 60000);
  assert.equal(subsidyFor(2.5, s), 69000);
  assert.equal(subsidyFor(3.3, s), 78000);
  assert.equal(subsidyFor(10, s), 78000);
  const r = price(cat, sel());
  const f = financeFor(r, cat.settings, { panelIsDcr: true });
  assert.equal(f.subsidy, 78000);
  assert.equal(f.net, 175000 - 78000);
  assert.equal(financeFor(r, cat.settings, { panelIsDcr: false }).subsidy, 0);
  assert.equal(f.yearlyUnits, Math.round(3.3 * cat.settings.savings.unitsPerKwpPerDay * 365));
  assert.ok(f.paybackYears! > 1 && f.paybackYears! < 10);
  // poor year (P90) from the design model's factor, never hard-coded; the basis is stored with the figures
  assert.equal(f.yearlyUnitsP90, Math.round(f.yearlyUnits * p90Factor()));
  assert.ok(f.yearlyUnitsP90! < f.yearlyUnits && f.yearlyUnitsP90! > f.yearlyUnits * 0.85);
  assert.deepEqual(f.basis, { unitsPerKwpPerDay: cat.settings.savings.unitsPerKwpPerDay, degradationPct: 0.5, tariffRisePct: 0 });
});

test("generation P50 3.7 units/kWp/day; sizing keeps 3.8, so recommended sizes (and prices) do not change", () => {
  assert.equal(SEED_CATALOG.settings.savings.unitsPerKwpPerDay, 3.7);
  assert.equal(SEED_CATALOG.settings.savings.sizingUnitsPerKwpPerDay, 3.8);
  assert.equal(SEED_CATALOG.settings.savings.co2KgPerUnit, 0.716);
  // 340 units a month: 340 / (3.8 × 30) = 2.98 → 3 kW, as before (3.7 would have given 3.06 → 4 kW)
  assert.equal(recommend(cat, { monthlyUnits: 340 }, SEED_RECOMMEND_RULES).selection.requestedKw, 3);
  const noSizing: Catalog = structuredClone(cat);
  delete noSizing.settings.savings.sizingUnitsPerKwpPerDay;
  assert.equal(recommend(noSizing, { monthlyUnits: 340 }, SEED_RECOMMEND_RULES).selection.requestedKw, 3);
  assert.match(recommend(cat, { monthlyUnits: 340 }, SEED_RECOMMEND_RULES).kwReason.en, /about 114 units a month/);
});

test("PM Surya Ghar chosen per quote: with / without subsidy, worked out by panel kWp", () => {
  const s = cat.settings.subsidy;
  // 1.1 kWp → 1.1 × 30,000; 2.2 kWp → 2 × 30,000 + 0.2 × 18,000; 3.3 kWp → 60,000 + 18,000 (the slabs end at 3 kW)
  assert.deepEqual(subsidyBreakdown(1.1, s).steps.map((x) => x.amount), [33000]);
  assert.equal(subsidyBreakdown(2.2, s).total, 63600);
  const b3 = subsidyBreakdown(3.3, s);
  assert.deepEqual(b3.steps.map((x) => [x.kw, x.perKw, x.amount]), [[2, 30000, 60000], [1, 18000, 18000]]);
  assert.equal(b3.total, 78000);
  assert.equal(subsidyBreakdown(3, { ...s, maxAmount: 70000 }).capped, true);

  const r = price(cat, sel());
  const withS = financeFor(r, cat.settings, { panelIsDcr: true, scheme: "PM_SURYA_GHAR" });
  const without = financeFor(r, cat.settings, { panelIsDcr: true, scheme: "NONE" });
  assert.equal(withS.subsidy, 78000);
  assert.equal(without.subsidy, 0);
  assert.equal(without.net, without.gross);
  assert.equal(without.subsidyPossible, 78000, "a quote without the subsidy still knows what the scheme would give");
  assert.ok(withS.paybackYears! < without.paybackYears!);
  assert.equal(withS.paybackYearsNoSubsidy, without.paybackYears);
  // unset = the scheme when subsidy is on (quotes made before the choice existed)
  assert.equal(financeFor(r, cat.settings, { panelIsDcr: true }).subsidy, 78000);
  // non-DCR panel: no subsidy, and the reason is known
  const nd = financeFor(r, cat.settings, { panelIsDcr: false, scheme: "PM_SURYA_GHAR" });
  assert.equal(nd.subsidy, 0);
  assert.equal(nd.subsidyBlocked, "DCR");
  // the choice is validated: only the two values
  assert.equal(selectionSchema.parse({ requestedKw: 3, subsidyScheme: "NONE" }).subsidyScheme, "NONE");
  assert.equal(createQuoteSchema.parse({ customerName: "A B", customerMobile: "9830000001", subsidyScheme: "PM_SURYA_GHAR" }).subsidyScheme, "PM_SURYA_GHAR");
  assert.throws(() => selectionSchema.parse({ requestedKw: 3, subsidyScheme: "FREE" }));
});

test("Savings over the years: degradation, payback from the running total, profit, return", () => {
  const r = price(cat, sel());
  const f = financeFor(r, cat.settings, { panelIsDcr: true, scheme: "PM_SURYA_GHAR" });
  const c = f.cumulative!;
  assert.equal(c.length, 25);
  assert.ok(c.every((v, i) => i === 0 || v > c[i - 1]), "running total grows");
  // year 2 saves a little less than year 1 (panels lose 0.5 % a year)
  assert.ok(c[1] - c[0] < c[0] && c[1] - c[0] > c[0] * 0.99);
  assert.equal(f.lifetimeSaving, c[24]);
  assert.equal(f.lifetimeProfit, f.lifetimeSaving! - f.net);
  const k = Math.floor(f.paybackYears!);
  assert.ok(c[k - 1] < f.net && c[k] >= f.net, "payback falls in the year the running total passes the cost");
  assert.equal(f.yearlyReturnPct, Math.round((f.yearlySaving / f.net) * 1000) / 10);
  assert.ok(f.lifetimeSaving! < f.yearlySaving * 25 && f.lifetimeSaving! > f.yearlySaving * 23);
  // a tariff rising 3 % a year saves more
  const up = financeFor(r, { ...cat.settings, savings: { ...cat.settings.savings, tariffRisePct: 3 } }, { panelIsDcr: true });
  assert.ok(up.lifetimeSaving! > f.lifetimeSaving!);
});

test("EMI formula", () => {
  assert.equal(emi(100000, 12, 12), 8885);
  assert.equal(emi(120000, 0, 12), 10000);
});

// ------------------------------------------------------------------ BOM, diff, presets, recommendation

test("BOM: options map to ERP materials with quantity rules", () => {
  const r = price(cat, sel({ floors: 2, choices: { earthing: "copper" } }));
  const bom = buildBom(cat, r);
  assert.equal(bom.find((b) => b.code === "PV-MOD-550")?.qty, 6);
  assert.equal(bom.find((b) => b.code === "CBL-DC-4")?.qty, 2 * r.cableM);
  assert.equal(bom.find((b) => b.code === "LAB-EXTRA-FLOOR")?.qty, 1);
  assert.ok(bom.some((b) => b.code === "EARTH-CU-10"));
});

test("diff lists what changed with the price effect", () => {
  const a = price(cat, sel());
  const b = price(cat, sel({ choices: { structure: "highrise", earthing: "copper" } }));
  const d = diffResults(a, b);
  assert.deepEqual(d.filter((c) => c.kind === "option").map((c) => [c.slotKey, c.delta]), [["structure", 15000], ["earthing", 15000], ["la", 2500]]);
});

test("presets apply on top of the selection", () => {
  const best = cat.presets.find((p) => p.key === "best")!;
  const r = price(cat, applyPreset(sel(), best));
  assert.equal(r.choices.panels, "waaree620");
  assert.equal(r.choices.earthing, "copper");
  assert.ok(r.choices.inverter.startsWith("prem-"));
});

test("recommendation: tin shed, 2 floors, 400 units, walkway → sized and explained", () => {
  const rec = recommend(cat, { monthlyUnits: 400, roofType: "TIN_SHED", floors: 2, walkway: "YES", roofAccess: "STAIRS", budget: "GOOD" }, SEED_RECOMMEND_RULES);
  assert.equal(rec.selection.requestedKw, 4); // 400 / (3.8 × 30 = 114) = 3.51 → 4
  assert.equal(rec.selection.choices.structure, "tin_rail");
  assert.equal(rec.selection.choices.walkway, "walkway");
  assert.ok(rec.reasons.structure.bn.length > 0);
  const r = price(cat, rec.selection);
  assert.equal(r.optionStatus.walkway.walkway, "RECOMMENDED");
  assert.equal(r.valid, true);
  // RCC with a tank → high-rise; no bill info → default 3 kW
  const rcc = recommend(cat, { roofType: "RCC", shadeOrTank: true, floors: 1 }, SEED_RECOMMEND_RULES);
  assert.equal(rcc.selection.requestedKw, 3);
  assert.equal(rcc.selection.choices.structure, "highrise");
  assert.equal(price(cat, rcc.selection).optionStatus.structure.highrise, "RECOMMENDED");
});

test("determinism: same input, same output", () => {
  const s = sel({ requestedKw: 4.2, floors: 3, roofType: "RCC", choices: { panels: "premier620", walkway: "walkway" } });
  assert.deepEqual(price(cat, s), price(cat, s));
});

// ------------------------------------------------------------------ structure designs (panel-count bands)

test("structure: one design up to 6 panels, the 10-panel design from 7 to 10, per structure type", () => {
  const costs = [4, 5, 6, 7, 8, 9, 10, 11].map((n) => price(cat, sel({ panelCount: n })).structure!.cost);
  assert.deepEqual(costs, [18000, 18000, 18000, 30000, 30000, 30000, 30000, 42000]);
  const seven = price(cat, sel({ panelCount: 7 }));
  assert.equal(seven.structure!.maxPanels, 10);
  assert.equal(seven.structure!.spare, 3);
  assert.equal(seven.structure!.tiers, 2, "double tier by default for 7–10");
  assert.equal(line(seven, "structure").amount, 30000 - 18000);
  assert.ok(seven.warnings.some((w) => w.code === "STRUCTURE_BAND" && w.vars?.max === 10));
  // high-rise has its own bands
  const hr = price(cat, sel({ panelCount: 7, choices: { structure: "highrise" } }));
  assert.equal(hr.structure!.cost, 55000);
  assert.equal(line(hr, "structure").amount, 55000 - 18000);
});

test("structure: single tier can be chosen where a design exists; otherwise the default is kept", () => {
  const single = price(cat, sel({ panelCount: 8, structureTiers: 1 }));
  assert.equal(single.structure!.tiers, 1);
  assert.equal(single.structure!.cost, 31000);
  assert.ok(price(cat, sel({ panelCount: 8 })).structure!.alternatives.some((a) => a.tiers === 1));
  assert.equal(price(cat, sel({ panelCount: 12, structureTiers: 1 })).structure!.tiers, 2, "no single-tier design for 11–14");
});

test("structure: base packages are unchanged at their baseline panel count", () => {
  for (const kw of [1, 2, 3, 4, 5, 6, 7, 8, 10]) {
    const r = price(cat, sel({ requestedKw: kw }));
    assert.equal(line(r, "structure").amount, 0, `${kw} kW`);
  }
});

test("structure: options without designs keep per-panel pricing; no covering design warns", () => {
  const tin = price(cat, sel({ roofType: "TIN_SHED", panelCount: 7 }));
  assert.equal(tin.structure, null);
  assert.equal(line(tin, "structure").amount, 7 * 2250 - 6 * 3000 + 0, "tin rail per panel vs low-rise 6-panel design");
  const c = structuredClone(cat);
  c.structureDesigns = c.structureDesigns!.filter((d) => d.maxPanels <= 10);
  const big = price(c, sel({ panelCount: 12 }));
  assert.ok(big.warnings.some((w) => w.code === "STRUCTURE_NO_DESIGN"));
});

test("structure: design checks find gaps and bad ranges", () => {
  assert.deepEqual(checkDesigns(cat.structureDesigns!), []);
  const gap = checkDesigns([{ ...cat.structureDesigns![0] }, { ...cat.structureDesigns![0], key: "x", minPanels: 9, maxPanels: 12 }]);
  assert.ok(gap.some((g) => g.includes("7–8")));
});

// ------------------------------------------------------------------ inverter brands, LA extension

test("inverter brands: the engine sizes the inverter inside the chosen brand", () => {
  for (const [key, prefix] of [["mtk-3k", "mtk-"], ["solis-3k", "solis-"], ["sung-3k", "sung-"], ["huaw-3k", "huaw-"], ["prem-3k", "prem-"]] as const) {
    const r = price(cat, sel({ choices: { inverter: key } }));
    assert.ok(r.choices.inverter.startsWith(prefix), `${key} → ${r.choices.inverter}`);
    const seven = price(cat, sel({ choices: { inverter: key }, panelCount: 7 }));
    assert.ok(seven.choices.inverter.startsWith(prefix) && seven.inverter!.acKw === 3.6, `${key} at 7 panels → ${seven.choices.inverter}`);
  }
  // brand premium over the PV Blink base, same size
  assert.equal(line(price(cat, sel({ choices: { inverter: "huaw-3k" } })), "inverter").amount, 11000);
  const brands = new Set(cat.options.filter((o) => o.slotKey === "inverter").map((o) => o.brandKey).filter(Boolean));
  for (const b of ["pvblink", "microtek", "growatt", "solis", "sungrow", "huawei"]) assert.ok(brands.has(b), b);
});

test("LA: copper included, brass +3,500; high-rise gets a 3 m extender by default at 2,500; staff adds whole pieces", () => {
  const low = price(cat, sel());
  assert.deepEqual([low.la.neededM, low.la.units, low.la.amount, low.la.mandatory], [0, 0, 0, false]);
  assert.equal(line(price(cat, sel({ choices: { la: "brass" } })), "la").amount, 3500);
  const hr = price(cat, sel({ choices: { structure: "highrise" } }));
  assert.deepEqual([hr.la.neededM, hr.la.units, hr.la.metres, hr.la.amount, hr.la.mandatory], [3, 1, 3, 2500, true]);
  assert.ok(hr.warnings.some((w) => w.code === "LA_EXTENSION"));
  // brass on high-rise: both add up on the LA line
  assert.equal(line(price(cat, sel({ choices: { structure: "highrise", la: "brass" } })), "la").amount, 6000);
  // staff: 4 m on the site → 2 pieces (6 m)
  const site = price(cat, sel({ choices: { structure: "highrise" }, laExtensionM: 4, laNote: "Mast on the stair room" }));
  assert.deepEqual([site.la.units, site.la.metres, site.la.amount, site.la.override, site.la.note], [2, 6, 5000, true, "Mast on the stair room"]);
  assert.equal(site.total - hr.total, 2500);
  // high-rise: the customer may decline (LA on the stair room); staff may also set 0 after the survey
  assert.equal(price(cat, sel({ choices: { structure: "highrise" }, answers: { laExtender: false } })).la.units, 0);
  assert.equal(price(cat, sel({ choices: { structure: "highrise" }, laExtensionM: 0 })).la.units, 0);
  // the customer can ask for one where it is not compulsory; on high-rise it changes nothing
  assert.equal(price(cat, sel({ answers: { laExtender: true } })).la.amount, 2500);
  assert.equal(price(cat, sel({ choices: { structure: "highrise" }, answers: { laExtender: true } })).la.units, 1);
  // staff can add one on low-rise too (e.g. a tall tank next to the array)
  assert.equal(price(cat, sel({ laExtensionM: 1 })).la.amount, 2500);
  // nonsense is clamped (30 m → 10 pieces)
  assert.equal(price(cat, sel({ laExtensionM: 999 })).la.units, 10);
});

test("free gifts: brush from ₹1,90,000; insurance from ₹2,00,000 with SS nuts & bolts", () => {
  const off = (r: ReturnType<typeof price>, k: string) => r.offers.find((o) => o.key === k)!;
  const base = price(cat, sel());
  assert.deepEqual([off(base, "brush").unlocked, off(base, "brush").shortBy], [false, 15000]);
  assert.deepEqual(off(base, "insurance").missing, [{ slotKey: "hardware", optionKey: "ss" }]);
  // SS nuts & bolts are priced per kW (placeholder ₹1,000/kW)
  assert.equal(line(price(cat, sel({ choices: { hardware: "ss" } })), "hardware").amount, Math.round(base.dcKwp * 1000));
  // high-rise (+15,000 + 2,500 extender) = 1,92,500 → brush unlocked, insurance not (needs SS and 2,00,000)
  const hr = price(cat, sel({ choices: { structure: "highrise" } }));
  assert.equal(hr.total, 192500);
  assert.equal(off(hr, "brush").unlocked, true);
  assert.equal(off(hr, "insurance").unlocked, false);
  const near = price(cat, sel({ choices: { structure: "highrise", hardware: "ss", la: "brass" } }));
  assert.deepEqual([near.total, off(near, "insurance").unlocked, off(near, "insurance").shortBy], [199300, false, 700]);
  const big = price(cat, sel({ choices: { structure: "highrise", hardware: "ss", la: "brass", earthing: "copper" } }));
  assert.ok(big.total >= 200000, String(big.total));
  assert.equal(off(big, "insurance").unlocked, true);
  // a discount that drops the total below the line takes the gift away
  assert.equal(off(price(cat, sel({ choices: { structure: "highrise" } }), { discount: { amount: 5000, reason: "x" } }), "brush").unlocked, false);
  // unlocked gifts go to the BOM at zero price
  assert.ok(buildBom(cat, big).some((b) => b.code === "GIFT-INS-1Y") && buildBom(cat, big).some((b) => b.code === "GIFT-BRUSH"));
  // admins can replace the offers
  const c2 = structuredClone(cat); c2.settings.offers = [{ key: "x", gift: { en: "Mug", bn: "মগ" }, minTotal: 100 }];
  assert.deepEqual(price(c2, sel()).offers.map((o) => [o.key, o.unlocked]), [["x", true]]);
});

test("push selling: the cheapest one-tap upgrades that unlock a gift", async () => {
  const { upgradesFor } = await import("../modules/configurator-quote/ui/Offers");
  const s0 = sel();
  const r0 = price(cat, s0);
  const brush = r0.offers.find((o) => o.key === "brush")!;
  const ups = upgradesFor(cat, s0, r0, brush, null);
  assert.ok(ups.length > 0 && ups.length <= 2);
  for (const u of ups) {
    const r = price(cat, u.selection);
    assert.equal(r.offers.find((o) => o.key === "brush")!.unlocked, true);
    assert.equal(r.total - r0.total, u.delta);
    assert.ok(!u.changes.some((c) => c.slotKey === "structure"), "never pushes the structure");
  }
  assert.ok(ups[0].delta <= (ups[1]?.delta ?? Infinity));
  // insurance always includes SS nuts & bolts
  const ins = upgradesFor(cat, s0, r0, r0.offers.find((o) => o.key === "insurance")!, null);
  for (const u of ins) assert.equal(u.selection.choices.hardware, "ss");
});

test("sheet roof: no LA extender and a walkway only there", () => {
  const tin = price(cat, sel({ roofType: "TIN_SHED", choices: { structure: "highrise", walkway: "walkway" }, answers: { laExtender: true } }));
  assert.equal(tin.la!.units, 0, "no extender on a tin shed");
  assert.equal(tin.la!.amount, 0);
  assert.equal(tin.choices.walkway, "walkway", "walkway can be added on a tin shed");
  assert.ok((tin.lines.find((l) => l.slotKey === "walkway")?.amount ?? 0) > 0);
  const rcc = price(cat, sel({ roofType: "RCC", choices: { walkway: "walkway" } }));
  assert.equal(rcc.optionStatus.walkway.walkway, "HIDDEN", "no walkway on RCC");
  assert.equal(rcc.choices.walkway, "none");
  assert.equal(rcc.lines.find((l) => l.slotKey === "walkway")?.amount ?? 0, 0);
});

test("structure: Library-linked designs are the only ones; more panels than the largest is an error", () => {
  const c = structuredClone(cat);
  const low = c.structureDesigns!.filter((d) => d.optionKey === "lowrise" && !d.kitKey);
  const lib = (max: number, min: number, extra: Partial<typeof low[number]> = {}) => ({ ...low[0], key: `lib-${max}`, minPanels: min, maxPanels: max, tiers: 1, cost: max * 4000, libraryId: `tpl${max}xxxxxxxx`, ...extra });
  c.structureDesigns = [...c.structureDesigns!.filter((d) => d.optionKey !== "lowrise" || d.kitKey), lib(4, 1), lib(6, 5), lib(10, 7, { unavailable: true })];
  const five = price(c, sel({ panelCount: 5 }));
  assert.equal(five.structure?.designKey, "lib-6");
  assert.equal(five.valid, true);
  const eight = price(c, sel({ panelCount: 8 }));
  assert.equal(eight.structure, null, "the hidden 10-panel structure is not offered");
  const w = eight.warnings.find((x) => x.code === "STRUCTURE_UNAVAILABLE");
  assert.equal(w?.severity, "error");
  assert.equal(w?.vars?.max, 6);
  assert.equal(eight.valid, false);
});
