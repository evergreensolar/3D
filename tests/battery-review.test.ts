// Hybrid + battery, review fixes: savings of off-grid / no-export designs, the backup-time check per strategy, SOC
// limits the designer sets, a small survey backup load, power cuts longer than their time of day, the quote's
// "What you changed" for quotes priced before the battery slot, the Library battery re-sync and one evaluation of a
// saved design on every surface (projectEngineering).
// Run: DATABASE_URL=mysql://… SESSION_SECRET=… npx tsx --test tests/battery-review.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { defaultBatteries, defaultHybridInverters, defaultModules } from "@/lib/engineering/catalog";
import { evaluate, orientationGroups, suggestDesign } from "@/lib/engineering/calc";
import { engineeringSchema } from "@/lib/engineering/schema";
import { financeUnitsOf, projectEngineering, savedEngineering, storageDesign } from "@/lib/engineering/store";
import { defaultBackup } from "@/lib/engineering/supply";
import { estimateEnergy } from "@/lib/energy/model";
import { batterySplit, computeFinance, DEFAULT_FINANCE } from "@/lib/finance/model";
import type { BatterySpec, EngineeringDesign, InverterSpec } from "@/lib/engineering/types";
import { applyAwaitingPrice, BATTERY_SLOT, diffResults, type CatalogOption, type PriceResult } from "../modules/configurator-quote/engine";
import { batteryOption, planBatterySync } from "../modules/configurator-quote/server/library-sync";

after(async () => { await db.$disconnect(); });

const D2R = Math.PI / 180;
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const KOL = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const mod = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const hy = defaultHybridInverters();
const hyb5 = hy.find((i) => i.acKw === 5 && i.topology === "hybrid")!;
const pcu = hy.find((i) => i.topology === "off-grid-pcu")!;
const bats = defaultBatteries();
const lfp100 = bats.find((b) => b.model.startsWith("LFP 48 V 100"))!;
const tub150 = bats.find((b) => b.model.includes("150"))!;
const south = Array.from({ length: 10 }, () => facing(180, 15));
const { groups } = orientationGroups(south, 0);
const E = estimateEnergy({ ...KOL, panels: south.map((normal) => ({ normal, uc: 25 })), shadeAt: () => south.map(() => 0) });
const ctx = { ...KOL, energy: E, panelsAvailable: 10, supply: { phase: 1 as const, sanctionedKw: 5 } };
const design = (inv: InverterSpec, bat: BatterySpec, o: Partial<EngineeringDesign> = {}): EngineeringDesign => ({
  ...suggestDesign(groups, mod, inv, 1, undefined, { systemType: "HYBRID", battery: bat, supply: { phase: 1, sanctionedKw: 5, monthlyUnits: 300, backup: null } }), ...o,
});
const titles = (cs: { level: string; title: string }[], level?: string) => cs.filter((c) => !level || c.level === level).map((c) => c.title);
const months = (k: number) => Array.from({ length: 12 }, () => k);
const FIN = { ...DEFAULT_FINANCE, monthlyUnits: 300 };

// ---------------------------------------------------------------- 1. savings of designs that cannot export

test("savings: an off-grid design credits no export and buys nothing; a no-export design credits no export", () => {
  const gen = months(650); // 7,800 units a year against 3,600 used: a big surplus
  const split = { source: "battery" as const, months: Array.from({ length: 12 }, () => ({ selfShare: 0.4, exportShare: 0.6 })) };
  const net = computeFinance(FIN, 5.5, gen, split);
  assert.ok(net.years[0].billWith < 0, "on a grid with export: the surplus is credited (net metering)");
  assert.equal(net.settlement, undefined);

  const og = computeFinance(FIN, 5.5, gen, { ...split, offGrid: true });
  assert.equal(og.settlement, "OFF_GRID");
  assert.equal(og.meteringMode, undefined);
  assert.equal(og.split!.exportedUnits, 0);
  assert.equal(og.split!.importedUnits, null, "no grid: nothing bought");
  assert.equal(og.surplusUnits, 0);
  assert.ok(og.years.every((y) => y.billWith >= 0), "no export credit in any year");
  assert.ok(og.months.every((m) => (m.billWith ?? 0) >= 0));
  // the saving is exactly the solar units used × the tariff (0.4 × 650 = 260 a month, under the 300 used)
  assert.equal(og.firstYearSaving, Math.round(260 * 12 * FIN.tariff));
  assert.equal(og.split!.selfUsedUnits, 3120);

  const nx = computeFinance({ ...FIN, meteringMode: "GROSS" }, 5.5, gen, { ...split, noExport: true });
  assert.equal(nx.settlement, "NO_EXPORT");
  assert.equal(nx.meteringMode, undefined, "the metering choice does not apply");
  assert.equal(nx.split!.exportedUnits, 0);
  assert.equal(nx.split!.importedUnits, 480);
  assert.equal(nx.firstYearSaving, og.firstYearSaving);
  // unknown consumption: only the units used count, never an export
  const nu = computeFinance({ ...FIN, monthlyUnits: null }, 5.5, gen, { ...split, noExport: true });
  assert.equal(nu.firstYearSaving, Math.round(260 * 12 * FIN.tariff));
});

test("savings from a real design: off-grid, PCU and 0 kW export limit settle without export; a hybrid with export is unchanged", () => {
  const gen = months(650);
  const og = evaluate(design(pcu, tub150, { inverter: pcu, systemType: "OFF_GRID", battery: { id: null, spec: tub150, series: 4, parallel: 2, strategy: "BACKUP", runM: 2 } }), ctx).battery!;
  assert.equal(og.grid, false);
  const sOg = batterySplit(og)!;
  assert.equal(sOg.offGrid, true);
  assert.equal(sOg.battery!.outageServedKwh, 0, "off-grid every unit is in the saving: no separate backup value");
  const fOg = computeFinance(FIN, 5.5, gen, sOg);
  assert.equal(fOg.settlement, "OFF_GRID");
  assert.equal(fOg.battery!.backupValueYear, 0);
  assert.equal(fOg.split!.exportedUnits, 0);

  const zero = evaluate(design(hyb5, lfp100, { exportLimitKw: 0 }), ctx).battery!;
  assert.equal(zero.exportAllowed, false);
  assert.equal(batterySplit(zero)!.noExport, true);
  assert.equal(computeFinance(FIN, 5.5, gen, batterySplit(zero)).settlement, "NO_EXPORT");
  const pc = evaluate(design(pcu, tub150, { inverter: pcu, battery: { id: null, spec: tub150, series: 4, parallel: 2, strategy: "BACKUP", runM: 2 } }), ctx).battery!;
  assert.equal(batterySplit(pc)!.noExport, true);

  const hyb = evaluate(design(hyb5, lfp100), ctx).battery!;
  assert.deepEqual([hyb.grid, hyb.exportAllowed], [true, true]);
  const s = batterySplit(hyb)!;
  assert.ok(!s.offGrid && !s.noExport);
  assert.equal(computeFinance(FIN, 5.5, gen, s).settlement, undefined);
});

// ---------------------------------------------------------------- 2. backup-time check per strategy

test("backup time: SELF_USE / TOU are judged from full and never fail; BACKUP still fails short of its reserve", () => {
  const noCuts = { criticalKw: 1, hours: 4, cutsPerDay: 0, cutHoursPerDay: 0 };
  for (const strategy of ["SELF_USE", "TOU"] as const) {
    const b = evaluate(design(hyb5, lfp100, { backup: noCuts, battery: { id: null, spec: lfp100, series: 1, parallel: 2, strategy, runM: 2 } }), ctx).battery!;
    const c = b.checks.find((x) => /^Battery: backup time/.test(x.title))!;
    assert.notEqual(c.level, "fail", `${strategy}: ${c.detail}`);
    assert.equal(c.level, "ok", `${strategy}: 8.1 h from full covers 4 h — ${c.detail}`);
    assert.match(c.detail, /from full/);
    assert.match(c.detail, /No power cuts entered/);
  }
  // a small bank on SELF_USE with cuts: short from full → a warning, not a failure
  const small = evaluate(design(hyb5, lfp100, { backup: { criticalKw: 3, hours: 8 }, battery: { id: null, spec: lfp100, series: 1, parallel: 1, strategy: "SELF_USE", runM: 2 } }), ctx).battery!;
  assert.equal(small.checks.find((x) => /^Battery: backup time/.test(x.title))!.level, "warn");
  // BACKUP with power cuts: the reserve is what counts (without any cuts entered it is at most a warning)
  const bk = evaluate(design(hyb5, lfp100, { backup: { criticalKw: 3, hours: 8, cutsPerDay: 1, cutHoursPerDay: 2 }, battery: { id: null, spec: lfp100, series: 1, parallel: 1, strategy: "BACKUP", runM: 2 } }), ctx).battery!;
  assert.equal(bk.checks.find((x) => /^Battery: backup time/.test(x.title))!.level, "fail");
});

// ---------------------------------------------------------------- 5. SOC limits the designer sets

test("SOC limits: the floor stays inside [min, max]; the schema refuses a highest charge below the normal-use floor", () => {
  // (a) lead-acid, highest charge 60 % (below the 70 % normal floor), SELF_USE with grid top-up
  const a = evaluate(design(hyb5, tub150, { battery: { id: null, spec: tub150, series: 4, parallel: 2, strategy: "SELF_USE", runM: 2, socMaxPct: 60, gridChargeToReserve: true } }), ctx).battery!;
  assert.ok(a.reservePct <= a.socMaxPct, `${a.reservePct} ≤ ${a.socMaxPct}`);
  for (const m of a.sim!.months) assert.ok(m.maxSocPct <= 60 + 0.1, `month ${m.month}: ${m.maxSocPct}`);
  assert.ok(titles(a.checks, "warn").includes("Battery: no room for daily use"));
  // (b) BACKUP, 45–50 %: the reserve can't go below the minimum
  const b = evaluate(design(hyb5, lfp100, { battery: { id: null, spec: lfp100, series: 1, parallel: 2, strategy: "BACKUP", runM: 2, socMaxPct: 50, socMinPct: 45 } }), ctx).battery!;
  assert.ok(b.reservePct >= b.socMinPct, `${b.reservePct} ≥ ${b.socMinPct}`);
  for (const m of b.sim!.months) assert.ok(m.minSocPct >= 45 - 0.1, `month ${m.month}: ${m.minSocPct}`);
  // schema
  const d = design(hyb5, tub150);
  assert.equal(engineeringSchema.safeParse({ ...d, battery: { ...d.battery!, socMaxPct: 60 } }).success, false);
  assert.equal(engineeringSchema.safeParse({ ...d, battery: { ...d.battery!, socMaxPct: 90 } }).success, true);
  const l = design(hyb5, lfp100);
  assert.equal(engineeringSchema.safeParse({ ...l, battery: { ...l.battery!, socMaxPct: 60 } }).success, true, "LFP floor is 20 %");
});

// ---------------------------------------------------------------- 6. a small survey backup load

test("a router-only backup (15 W) from the survey still makes a design that saves", () => {
  const bk = defaultBackup({ cutsPerDay: 1, cutHoursPerDay: 2, cutTimes: ["EVENING"], backupHoursWanted: 4, criticalLoadW: 15, criticalLoads: [], existingInverterBattery: null, existingDg: null, batteryLocation: null, batteryToInverterM: null });
  assert.equal(bk.criticalKw, 0.05);
  const d = { ...design(hyb5, lfp100), backup: bk };
  const r = engineeringSchema.safeParse(d);
  assert.ok(r.success, r.success ? "" : r.error.issues[0]?.message);
});

// ---------------------------------------------------------------- 4. long power cuts

test("power cuts longer than their time of day are modelled in full and flagged", () => {
  const b = evaluate(design(hyb5, lfp100, { backup: { criticalKw: 1, hours: 4, cutsPerDay: 1, cutHoursPerDay: 10, cutTimes: ["EVENING"] } }), ctx).battery!;
  assert.equal(b.sim!.outageSlots.length, 20, "10 h, not the 5 h evening window");
  assert.equal(b.backup.cuts, "14:30–00:30");
  assert.ok(titles(b.checks, "warn").includes("Battery: power cuts longer than their time of day"));
  assert.ok(b.sim!.assumptions.some((x) => /do not fit in the chosen time of day/.test(x)));
  const ok = evaluate(design(hyb5, lfp100), ctx).battery!;
  assert.ok(!titles(ok.checks).includes("Battery: power cuts longer than their time of day"));
});

// ---------------------------------------------------------------- 9. off-grid figures

test("off-grid: no reserve is kept; the hours are the autonomy from full; wording has no grid", () => {
  const b = evaluate(design(pcu, tub150, { inverter: pcu, systemType: "OFF_GRID", battery: { id: null, spec: tub150, series: 4, parallel: 2, strategy: "BACKUP", runM: 2 } }), ctx).battery!;
  assert.equal(b.reservePct, b.socMinPct);
  assert.equal(b.backupHoursGuaranteed, b.backupHoursFull);
  assert.equal(b.sim!.floorPct, b.socMinPct);
  assert.ok(!titles(b.checks).includes("Battery: reserve capped"));
  const c = b.checks.find((x) => /^Battery: backup time/.test(x.title))!;
  assert.match(c.detail, /from a full battery/);
  assert.ok(!b.checks.some((x) => /grid charging|grid top-up/.test(x.detail)), "no grid advice off-grid");
});

// ---------------------------------------------------------------- 7. "What you changed" for older quotes

test("diffResults: a quote priced before the battery slot shows no '— → none' change; a real battery still shows", () => {
  const base = { dcKwp: 3.3, panelCount: 6, floors: 1, extraPanels: { amount: 0 }, basePrice: 100000, discount: null } as unknown as PriceResult;
  const before = { ...base, choices: { panels: "p1", inverter: "i1" }, lines: [{ slotKey: "panels", amount: 0 }, { slotKey: "inverter", amount: 0 }] } as unknown as PriceResult;
  const now = { ...before, choices: { ...before.choices, [BATTERY_SLOT]: "none" }, lines: [...before.lines, { slotKey: BATTERY_SLOT, amount: 0 }] } as unknown as PriceResult;
  assert.deepEqual(diffResults(before, now), []);
  assert.deepEqual(diffResults(now, before), []);
  const withBat = { ...now, choices: { ...now.choices, [BATTERY_SLOT]: "lfp-5" }, lines: [...before.lines, { slotKey: BATTERY_SLOT, amount: 95000 }], battery: { optionKey: "lfp-5" } } as unknown as PriceResult;
  const ch = diffResults(before, withBat);
  assert.equal(ch.length, 1);
  assert.deepEqual([ch[0].slotKey, ch[0].from, ch[0].to, ch[0].delta], [BATTERY_SLOT, null, "lfp-5", 95000]);
});

// ---------------------------------------------------------------- 10. Library battery re-sync

test("Library battery re-sync keeps an admin's spec edits, terms and per-package amounts; a per-package price clears the wait", () => {
  const spec = { ...lfp100, make: "Maker", model: "M5", source: "ond" } as unknown as BatterySpec;
  const row = { id: "eqB", make: "Maker", model: "M5", rating: 5120, spec, seeded: false, active: true };
  const first = batteryOption(row, undefined);
  assert.equal(first.spec.awaitingPrice, true);
  // the admin edits the figures and prices it per package only (PriceWizard saveExtra)
  const edited: CatalogOption = { ...first, spec: { ...first.spec, backupHrsAt1kW: 3.5, replaceYear: 9, extraByPkg: { p3: 90000 } }, terms: [{ ...first.terms[0], rate: 0 }] };
  const cleared = applyAwaitingPrice(BATTERY_SLOT, { ...edited.spec }, edited.terms, first.terms, undefined);
  assert.equal(cleared.awaitingPrice, undefined, "a per-package amount is a price");
  const admin: CatalogOption = { ...edited, spec: cleared };
  const again = planBatterySync([admin], [row]).upsert[0];
  assert.equal(again.spec.backupHrsAt1kW, 3.5);
  assert.equal(again.spec.replaceYear, 9);
  assert.deepEqual(again.spec.extraByPkg, { p3: 90000 });
  assert.equal(again.spec.awaitingPrice, undefined, "still priced after a re-sync");
  assert.deepEqual(again.terms, admin.terms);
  // Library figures still follow the Library
  const bigger = planBatterySync([admin], [{ ...row, spec: { ...spec, kwh: 10.24, ah: 200 } }]).upsert[0];
  assert.equal(bigger.spec.kwh, 10.24);
  // unchanged amounts do not clear the wait
  const same = applyAwaitingPrice(BATTERY_SLOT, { ...first.spec, extraByPkg: { p3: 90000 } }, first.terms, first.terms, { p3: 90000 });
  assert.equal(same.awaitingPrice, true);
});

// ---------------------------------------------------------------- 8. one evaluation everywhere

test("projectEngineering: a battery design gets the savings' monthly units (as in the editor); on-grid is evaluated as before", async () => {
  const bd = design(hyb5, lfp100, { load: { monthlyUnits: null, shape: "RESIDENTIAL", seasonal: true } });
  const v = { engineering: bd as unknown as object, energyEstimate: E as unknown as object, shadingSummary: null, detectedPanelCount: 10 } as Parameters<typeof savedEngineering>[1];
  const p = { id: "no-such-project", ...KOL, latitude: KOL.lat, longitude: KOL.lng, finance: { monthlyUnits: 420 } } as Parameters<typeof projectEngineering>[0];
  assert.equal(financeUnitsOf(p), 420);
  assert.ok(storageDesign(v));
  const plain = savedEngineering(p, v, null)!;
  assert.equal(plain.result.battery!.load.source, "pv-equal");
  const one = (await projectEngineering(p, v, null))!;
  assert.equal(one.result.battery!.load.source, "finance");
  assert.equal(one.result.battery!.load.monthlyUnits, 420);
  const editor = evaluate(bd, { ...KOL, energy: E, panelsAvailable: 10, shadingPct: null, supply: null, monthlyUnits: 420 });
  assert.equal(JSON.stringify(one.result.battery), JSON.stringify(editor.battery), "same figures as the editor");
  // on-grid: identical to savedEngineering without a supply
  const og = suggestDesign(groups, mod, hyb5, 1);
  const vo = { ...v, engineering: { ...og, inverter: hyb5 } as unknown as object } as Parameters<typeof savedEngineering>[1];
  const ogDesign = vo.engineering as unknown as EngineeringDesign;
  if (!storageDesign(vo)) assert.equal(JSON.stringify((await projectEngineering(p, vo))!.result), JSON.stringify(savedEngineering(p, vo)!.result));
  else assert.fail(`on-grid design read as a storage design: ${ogDesign.systemType}`);
});
