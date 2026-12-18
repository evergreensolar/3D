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

// ---------------------------------------------------------------- metering modes, battery (hybrid + battery, WP4)
import { createHash } from "node:crypto";
import { batterySplit, profileSplit, storageFor, type FinanceStorage } from "../lib/finance/model";
import { financeSchema } from "../lib/finance/schema";

const flat = { ...DEFAULT_FINANCE, tariff: 8, tariffEscalationPct: 0, degradationPct: 0, exportRate: 2, years: 25 };
const gen500 = Array(12).fill(500);

test("net metering (the default) is unchanged: same figures as before metering modes existed, no new keys", () => {
  // hash of [computeFinance(DEFAULT_FINANCE, 5, 12 × 500), computeFinance({ …, monthlyUnits: 300 }, 5, 12 × 500)] taken at HEAD a3c4ced
  const now = [computeFinance(DEFAULT_FINANCE, 5, gen500), computeFinance({ ...DEFAULT_FINANCE, monthlyUnits: 300 }, 5, gen500)];
  assert.equal(createHash("sha256").update(JSON.stringify(now)).digest("hex"), "d7ccf025cedc077ca200abe23e66eed263ec94c5d422de638a2510a5d60405e4");
  const a = computeFinance({ ...flat, monthlyUnits: 300 }, 5, gen500);
  assert.deepEqual(computeFinance({ ...flat, monthlyUnits: 300, meteringMode: "NET" }, 5, gen500, null), a);
  for (const k of ["meteringMode", "split", "battery"]) assert.ok(!(k in a), k);
  assert.ok(a.years.every((y) => !("backupValue" in y) && !("netCumulative" in y)));
  // net metering needs no split: storageFor gives none without a battery
  assert.equal(storageFor({ monthlyUnits: 300 }, { perKwp: [[1]], hours: [12] }, 5, null), null);
});

test("net billing: imports at the tariff, exports at the export rate, from the design's self-use split", () => {
  const split: FinanceStorage = { source: "battery", months: Array.from({ length: 12 }, () => ({ selfShare: 0.4, exportShare: 0.55 })) };
  const r = computeFinance({ ...flat, monthlyUnits: 300, meteringMode: "NET_BILLING" }, 5, gen500, split);
  // a month: 200 used at home, 275 exported, 100 bought → bill 100 × 8 − 275 × 2 = 250 instead of 2,400
  assert.equal(r.months[0].billWithout, 2400);
  assert.equal(r.months[0].billWith, 250);
  assert.equal(r.months[0].saving, 2150);
  assert.equal(r.firstYearSaving, 2150 * 12);
  assert.equal(r.meteringMode, "NET_BILLING");
  assert.deepEqual(r.split, { selfUsedUnits: 2400, exportedUnits: 3300, importedUnits: 1200, from: "battery" });
  // the same system on net metering saves more (exports count at the tariff up to the year's use)
  assert.ok(computeFinance({ ...flat, monthlyUnits: 300 }, 5, gen500).firstYearSaving > r.firstYearSaving);
  // without a split each month is settled on its own: 300 used, 200 exported → credit 400
  const m = computeFinance({ ...flat, monthlyUnits: 300, meteringMode: "NET_BILLING" }, 5, gen500);
  assert.equal(m.months[0].billWith, -400);
  assert.equal(m.split!.from, "monthly");
});

test("gross metering: all solar sold at the export rate, all use bought at the tariff", () => {
  const r = computeFinance({ ...flat, monthlyUnits: 300, meteringMode: "GROSS" }, 5, gen500);
  assert.equal(r.months[0].billWith, 2400 - 1000);
  assert.equal(r.firstYearSaving, 12000);
  assert.deepEqual(r.split, { selfUsedUnits: 0, exportedUnits: 6000, importedUnits: 3600, from: "monthly" });
  const noUse = computeFinance({ ...flat, meteringMode: "GROSS" }, 5, gen500);
  assert.equal(noUse.firstYearSaving, 12000);
});

test("battery: backup value a year apart from the bill, replacement in its life year (only with an admin's cost)", () => {
  const bat: FinanceStorage = { source: "battery", months: null, battery: { usableKwh: 8.7, replaceYear: 10, backupHours: 4, outageServedKwh: 330 } };
  const r = computeFinance({ ...flat, monthlyUnits: 300, backupValuePerKwh: 25 }, 5, gen500, bat);
  const plain = computeFinance({ ...flat, monthlyUnits: 300 }, 5, gen500);
  assert.equal(r.firstYearSaving, plain.firstYearSaving, "net metering: the battery adds no bill saving");
  assert.equal(r.totalSaving, plain.totalSaving);
  const b = r.battery!;
  assert.equal(b.backupValueYear, 8250);
  assert.equal(b.backupValueTotal, 8250 * 25);
  assert.deepEqual(b.replacementYears, [10, 20]);
  assert.equal(b.replacementCost, null);
  assert.equal(b.replacementTotal, 0);
  assert.equal(b.netBenefitTotal, plain.totalSaving + 8250 * 25);
  const c = computeFinance({ ...flat, monthlyUnits: 300, batteryReplaceCost: 100000 }, 5, gen500, bat).battery!;
  assert.equal(c.backupValueYear, 330 * 25, "default ₹25 a unit");
  assert.equal(c.replacementTotal, 200000);
  assert.equal(c.netBenefitTotal, plain.totalSaving + 8250 * 25 - 200000);
  const yrs = computeFinance({ ...flat, monthlyUnits: 300, batteryReplaceCost: 100000 }, 5, gen500, bat).years;
  assert.equal(yrs[9].replacement, 100000);
  assert.equal(yrs[10].replacement, 0);
  assert.equal(yrs[24].netCumulative, c.netBenefitTotal);
});

test("battery split from the design's simulation, and the no-battery split from the PV profile", async () => {
  const { defaultBatteries, defaultHybridInverters, defaultModules } = await import("../lib/engineering/catalog");
  const { evaluate, orientationGroups, suggestDesign } = await import("../lib/engineering/calc");
  const { estimateEnergy } = await import("../lib/energy/model");
  const D2R = Math.PI / 180;
  const south = Array.from({ length: 10 }, () => [0, Math.cos(15 * D2R), Math.sin(15 * D2R)] as [number, number, number]);
  const E = estimateEnergy({ lat: 22.57, lng: 88.36, northOffsetDeg: 0, panels: south.map((normal) => ({ normal, uc: 29 })), shadeAt: () => south.map(() => 0) });
  const mod = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
  const inv = defaultHybridInverters().find((i) => i.acKw === 5 && i.topology === "hybrid")!;
  const bat = defaultBatteries().find((b) => b.model.startsWith("LFP 48 V 100"))!;
  const d = suggestDesign(orientationGroups(south, 0).groups, mod, inv, 1, undefined, { systemType: "HYBRID", battery: bat, supply: { phase: 1, sanctionedKw: 5, monthlyUnits: 300, backup: null } });
  const B = evaluate(d, { lat: 22.57, lng: 88.36, northOffsetDeg: 0, energy: E, panelsAvailable: 10 }).battery!;
  const s = batterySplit(B)!;
  assert.equal(s.source, "battery");
  assert.equal(s.months!.length, 12);
  assert.ok(s.months!.every((m) => m.selfShare > 0 && m.selfShare <= 1 && m.exportShare >= 0 && m.selfShare + m.exportShare <= 1.0001));
  assert.equal(s.battery!.replaceYear, Math.floor(B.life.years));
  assert.equal(s.battery!.outageServedKwh, B.sim!.annual.outageServedKwh);
  assert.equal(batterySplit(null), null);
  // the profile split (no battery): self + export = 1; a bigger system uses a smaller share at home
  const p = profileSplit({ perKwp: E.profile, hours: E.hours, kwp: 5, monthlyUnits: 300 })!;
  assert.ok(p.months!.every((m) => Math.abs(m.selfShare + m.exportShare - 1) < 1e-9));
  const big = profileSplit({ perKwp: E.profile, hours: E.hours, kwp: 10, monthlyUnits: 300 })!;
  assert.ok(big.months![5].selfShare < p.months![5].selfShare);
  // with the battery the share used at home is higher than without
  const yearShare = (x: FinanceStorage) => x.months!.reduce((a, m) => a + m.selfShare, 0) / 12;
  assert.ok(yearShare(s) > yearShare(profileSplit({ perKwp: E.profile, hours: E.hours, kwp: B.info.pvKwp, monthlyUnits: 300 })!));
});

test("finance inputs: old inputs stay valid; metering, backup value and replacement cost are checked", () => {
  const old = { tariff: 7.5, tariffEscalationPct: 3, monthlyUnits: 300, exportRate: 2.5, degradationPct: 0.5, years: 25 };
  assert.deepEqual(financeSchema.parse(old), old);
  assert.ok(financeSchema.safeParse({ ...old, meteringMode: "NET_BILLING", backupValuePerKwh: 25, batteryReplaceCost: 120000 }).success);
  assert.ok(financeSchema.safeParse({ ...old, batteryReplaceCost: null }).success);
  for (const bad of [{ meteringMode: "FOO" }, { backupValuePerKwh: -1 }, { backupValuePerKwh: 1000 }, { batteryReplaceCost: -5 }, { meteringMode: 3 }])
    assert.ok(!financeSchema.safeParse({ ...old, ...bad }).success, JSON.stringify(bad));
});
