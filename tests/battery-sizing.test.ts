// Hybrid + battery, WP2: bank sizing, reserve and backup hours, compatibility checks, battery cable / breaker, backup
// (EPS) side, and the battery block of evaluate() (checks, cables, protection, earthing, BOM, simulation, storage losses).
import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultBatteries, defaultHybridInverters, defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { adjustedYield, evaluate, orientationGroups, suggestDesign } from "@/lib/engineering/calc";
import {
  backupNeedKwh, batteryCable, batteryDefaults, batteryPower, epsSide, evaluateBattery, inverterBomItem, packOf, pvSlots, sizeBank, storageEff, suggestBattery,
} from "@/lib/engineering/battery";
import { engineeringSchema } from "@/lib/engineering/schema";
import { estimateEnergy, PROFILE_HOURS } from "@/lib/energy/model";
import type { BatterySpec, DesignBackup, EngineeringDesign, InverterSpec } from "@/lib/engineering/types";

const D2R = Math.PI / 180;
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const KOL = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const mod = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const dual = defaultInverters().find((i) => i.model === "MIN 5000TL-X")!;
const hy = defaultHybridInverters();
const hyb5 = hy.find((i) => i.acKw === 5 && i.topology === "hybrid")!;
const hyb8 = hy.find((i) => i.acKw === 8)!;
const hv10 = hy.find((i) => i.battery!.bus === "HV")!;
const pcu = hy.find((i) => i.topology === "off-grid-pcu")!;
const bats = defaultBatteries();
const lfp100 = bats.find((b) => b.model.startsWith("LFP 48 V 100"))!;
const hvMod = bats.find((b) => b.bus === "HV")!;
const tub150 = bats.find((b) => b.model.includes("150"))!;
const need4h: DesignBackup = { criticalKw: 1, hours: 4 };
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
const south = Array.from({ length: 10 }, () => facing(180, 15));
const { groups } = orientationGroups(south, 0);
const E = estimateEnergy({ ...KOL, panels: south.map((normal) => ({ normal, uc: 25 })), shadeAt: () => south.map(() => 0) });
const ctx = (energy = E as typeof E | null, supply: Parameters<typeof evaluate>[1]["supply"] = { phase: 1, sanctionedKw: 5 }) => ({ ...KOL, energy, panelsAvailable: 10, supply });
const hybrid = (inv: InverterSpec, bat: BatterySpec, o: Partial<EngineeringDesign> = {}): EngineeringDesign => ({
  ...suggestDesign(groups, mod, inv, 1, undefined, { systemType: "HYBRID", battery: bat, supply: { phase: 1, sanctionedKw: 5, monthlyUnits: 300, backup: null } }), ...o,
});
const titles = (cs: { level: string; title: string }[], level?: string) => cs.filter((c) => !level || c.level === level).map((c) => c.title);

// ---------------------------------------------------------------- sizing

test("sizing example (WB home): 1 kW × 4 h on 48 V LFP → 2 × 5.12 kWh, reserve ≈ 52 %, 4.0 h guaranteed, 8.1 h full", () => {
  const z = sizeBank(lfp100, hyb5, need4h);
  assert.equal(z.needKwh, 4);
  assert.ok(near(z.requiredKwh, 6.35, 0.01), `${z.requiredKwh}`); // 4 / (0.85 × 0.975 × 0.95 × 0.8)
  assert.deepEqual([z.series, z.parallel, z.kRate], [1, 2, 1]);
  assert.match(z.formula, /= 6\.35 kWh → 1 in series × 2 in parallel × 5\.12 kWh = 10\.24 kWh$/);
  const r = evaluate(hybrid(hyb5, lfp100), ctx()).battery!;
  assert.ok(near(r.nomKwh, 10.24, 1e-9) && near(r.usableKwh, 8.704, 1e-9));
  assert.equal(r.reservePct, 52.2);
  assert.ok(near(r.backupHoursGuaranteed, 4, 0.01), `${r.backupHoursGuaranteed}`);
  assert.ok(near(r.backupHoursFull, 8.06, 0.01), `${r.backupHoursFull}`);
  assert.ok(near(r.backupHoursEol, 8.06 * 0.7, 0.01), "end of warranty: 70 % left");
  assert.deepEqual([r.sizing.recommendedSeries, r.sizing.recommendedParallel], [1, 2]);
  assert.deepEqual([r.socMaxPct, r.socMinPct, r.strategy], [95, 10, "BACKUP"]);
  assert.equal(r.eff.acToAcPct, 87.5); // 0.97 × 0.95 × 0.95
});

test("sizing: tubular 12 V 150 Ah needs 9.9 kWh → 4 in series × 2 strings = 14.4 kWh (48 V); a list of loads sets the need", () => {
  const z = sizeBank(tub150, hyb5, need4h);
  assert.ok(near(z.requiredKwh, 9.89, 0.01), `${z.requiredKwh}`); // 4 / (0.70 × 0.894 × 0.95 × 0.8 × 0.85)
  assert.deepEqual([z.series, z.parallel, z.kRate], [4, 2, 0.85]);
  assert.equal(packOf(tub150, 4, 2).nomKwh, 14.4);
  assert.deepEqual(batteryDefaults(tub150), { socMaxPct: 100, socMinPct: 30, normalFloorPct: 70 });
  // 4 fans × 75 W × 6 h + router 20 W × 8 h = 1.96 kWh
  assert.ok(near(backupNeedKwh({ criticalKw: 0.32, hours: 6, criticalLoads: [{ what: "Fan", watts: 75, qty: 4, hours: 6 }, { what: "Router", watts: 20, qty: 1, hours: 8 }] }), 1.96, 1e-9));
  // HV: the fewest 44.8 V modules that reach the inverter's 160 V minimum
  assert.equal(sizeBank(hvMod, hv10, need4h).series, 4);
  // parallel never above the module's limit
  assert.equal(sizeBank(lfp100, hyb5, { criticalKw: 5, hours: 24 }).parallel, lfp100.parallelMax);
});

test("suggestBattery / suggestDesign: a hybrid start carries type, backup, load and a sized bank, and validates; on-grid stays as before", () => {
  const b = suggestBattery({ ...lfp100, id: "bat1" }, hyb5, need4h);
  assert.deepEqual([b.id, b.series, b.parallel, b.strategy, b.runM], ["bat1", 1, 2, "BACKUP", 2]);
  assert.equal((b.spec as { id?: string }).id, undefined);
  const d = hybrid(hyb5, lfp100);
  assert.equal(d.systemType, "HYBRID");
  assert.deepEqual(d.backup, { criticalKw: 1, hours: 4, epsRunM: 5, cutsPerDay: 1, cutHoursPerDay: 1.5, cutTimes: ["EVENING"] });
  assert.deepEqual(d.load, { monthlyUnits: 300, shape: "RESIDENTIAL", seasonal: true });
  const v = engineeringSchema.safeParse(d);
  assert.ok(v.success, v.success ? "" : JSON.stringify(v.error.issues[0]));
  assert.deepEqual(suggestDesign(groups, mod, dual, 1, undefined, { systemType: "ON_GRID", battery: lfp100 }), suggestDesign(groups, mod, dual));
  assert.deepEqual(suggestDesign(groups, mod, dual, 1, undefined, {}), suggestDesign(groups, mod, dual));
});

// ---------------------------------------------------------------- checks

test("checks: a 48 V pack on an HV inverter fails the bus and the voltage window", () => {
  const r = evaluate(hybrid(hv10, lfp100, { inverter: hv10, battery: { id: null, spec: lfp100, series: 1, parallel: 2, strategy: "BACKUP", runM: 2 } }), ctx(E, { phase: 3, sanctionedKw: 10 }));
  const fails = titles(r.battery!.checks, "fail");
  assert.ok(fails.includes("Battery: LV battery on a HV inverter"), fails.join(" | "));
  assert.ok(fails.includes("Battery: voltage outside the inverter's window"), fails.join(" | "));
  assert.match(r.battery!.checks.find((c) => c.title.includes("voltage outside"))!.detail, /Pack 44\.8–57\.6 V .* 160–700 V/);
  assert.equal(r.score, "fail");
  // the HV module stack fits
  const ok = evaluate(hybrid(hv10, hvMod, { inverter: hv10, battery: { id: null, spec: hvMod, series: 4, parallel: 1, strategy: "BACKUP", runM: 2 } }), ctx(E, { phase: 3, sanctionedKw: 10 }));
  assert.ok(titles(ok.battery!.checks, "ok").includes("Battery: voltage window"));
  assert.match(ok.battery!.breaker, /^2-pole DC MCB \/ gPV fuse \d+ A, ≥ 277 V DC/); // 1.2 × 4 × 57.6
});

test("checks: C-rate warns above 0.5C and fails above 1C (LFP); lead-acid above 0.15C", () => {
  const fast: BatterySpec = { ...lfp100, maxChargeA: 100 };
  const one = (inv: InverterSpec, spec: BatterySpec, parallel = 1) => evaluate(hybrid(inv, spec, { inverter: inv, battery: { id: null, spec, series: spec.bus === "LV" && spec.nomV < 20 ? 4 : 1, parallel, strategy: "BACKUP", runM: 2 } }), ctx(null)).battery!;
  const w = one(hyb5, fast);
  assert.ok(near(w.cRateCharge, 5 / 5.12, 1e-9), `${w.cRateCharge}`);
  assert.ok(titles(w.checks, "warn").includes("Battery: high charge rate"));
  const f = one(hyb8, { ...lfp100, maxChargeA: 150 });
  assert.ok(near(f.chargeKw, (150 * 51.2) / 1000, 1e-9)); // pack limit below the 8 kW / 190 A inverter
  assert.ok(titles(f.checks, "fail").includes("Battery: charge rate too high"));
  assert.ok(titles(one(hyb5, lfp100, 2).checks, "ok").includes("Battery: charge rate"), "0.49C is fine");
  const lead = one(hyb5, { ...tub150, maxChargeA: 30 });
  assert.ok(titles(lead.checks, "warn").includes("Battery: high charge rate"), "lead-acid at 0.2C");
});

test("checks: grid-tie inverter, missing battery, on-grid with a battery, PCU export limit, lead-acid on an LFP-only port, BMS", () => {
  // a hybrid system with a grid-tie inverter
  const gt = evaluate(hybrid(dual, lfp100, { inverter: dual }), ctx());
  assert.ok(titles(gt.checks, "fail").includes("Battery: inverter has no battery port"));
  // hybrid, no battery yet
  const { battery: _b, ...noBat } = hybrid(hyb5, lfp100);
  const nb = evaluate(noBat, ctx());
  assert.ok(titles(nb.checks, "warn").includes("Battery: none chosen yet"));
  assert.equal(nb.battery, undefined);
  // on-grid design that still carries a battery: ignored, flagged
  const og = evaluate({ ...hybrid(hyb5, lfp100), systemType: "ON_GRID" }, ctx());
  assert.equal(og.battery, undefined);
  assert.ok(titles(og.checks, "warn").includes("Battery not used"));
  // an inverter that cannot hold an export limit
  const noLim = { ...hyb5, exportLimit: false };
  assert.ok(titles(evaluate(hybrid(noLim, lfp100, { inverter: noLim, exportLimitKw: 0 }), ctx(null)).checks, "fail").includes("Battery: export limit not supported"));
  assert.ok(!titles(evaluate(hybrid(hyb5, lfp100, { exportLimitKw: 0 }), ctx(null)).checks).includes("Battery: export limit not supported"));
  // the PCU takes lead-acid only; it never exports, so a limit is met anyway
  const pc = evaluate(hybrid(pcu, lfp100, { inverter: pcu, exportLimitKw: 0 }), ctx(null));
  const pf = titles(pc.checks, "fail");
  assert.ok(pf.includes("Battery: battery type not supported") && !pf.includes("Battery: export limit not supported"), pf.join(" | "));
  // LFP without a BMS
  const nobms = evaluate(hybrid(hyb5, { ...lfp100, bms: false, bmsComm: ["NONE"] }), ctx(null));
  assert.ok(titles(nobms.checks, "fail").includes("Battery: lithium battery without a BMS"));
  // hot room: warn above 35 °C, fail outside the battery's range
  const hot = evaluate(hybrid(hyb5, lfp100, { battery: { ...hybrid(hyb5, lfp100).battery!, tempC: 40 } }), ctx(null));
  assert.ok(titles(hot.checks, "warn").includes("Battery: hot battery room"));
  assert.ok(hot.battery!.life.calendarYears < 7.6, "15 y at 25 °C → 5.3 y at 40 °C");
});

test("checks: autonomy short, reserve capped, backup output below the critical load, slow change-over", () => {
  const d = hybrid(hyb5, lfp100, { backup: { criticalKw: 1, hours: 12 } });
  const r = evaluate(d, ctx(null)).battery!; // bank still 2 × 5.12 kWh: 12 h needs more
  assert.ok(titles(r.checks, "warn").includes("Battery: reserve capped"), titles(r.checks).join(" | "));
  assert.equal(r.reservePct, 80); // 95 − 15
  assert.ok(titles(r.checks).includes("Battery: backup time short"));
  const big = evaluate(hybrid(hyb5, lfp100, { backup: { criticalKw: 6, hours: 1 } }), ctx(null)).battery!;
  const bf = titles(big.checks, "fail");
  assert.ok(bf.includes("Battery: backup output too small") && bf.includes("Battery: discharge power below the critical load"), bf.join(" | "));
  const slow = evaluate(hybrid({ ...hyb5, backup: { ...hyb5.backup!, switchMs: 30 } }, lfp100, { inverter: { ...hyb5, backup: { ...hyb5.backup!, switchMs: 30 } } }), ctx(null)).battery!;
  assert.ok(titles(slow.checks, "warn").includes("Battery: slow change-over"));
});

// ---------------------------------------------------------------- cable, breaker, EPS

test("battery cable: 5 kW on 48 V → 147 A design, 160 A breaker, 35 mm², drop < 1 % over 2 m; a thin override fails", () => {
  const c = batteryCable({ dischargeKw: 5, packVMin: 44.8, packV: 51.2, packVMax: 57.6, etaInv: 0.95, runM: 2, bus: "LV" });
  assert.ok(near(c.iMaxA, 117.5, 0.1) && near(c.designA, 146.9, 0.1), `${c.designA}`);
  assert.equal(c.breakerA, 160);
  assert.equal(c.cable.mm2, 35);
  assert.ok(c.cable.dropPct < 1 && near(c.cable.dropPct, 0.74, 0.01), `${c.cable.dropPct}`);
  assert.match(c.breaker, /^2-pole DC MCCB \/ class-T fuse 160 A, ≥ 125 V DC/);
  const r = evaluate(hybrid(hyb5, lfp100, { battery: { ...hybrid(hyb5, lfp100).battery!, mm2: 25 } }), ctx(null));
  assert.ok(titles(r.checks, "fail").includes("Battery: battery cable too thin"));
  assert.ok(r.battery!.cableOptions.options.some((o) => o.mm2 === 35 && o.ok));
  // long run: a thicker cable for the 1 % drop
  assert.ok(batteryCable({ dischargeKw: 5, packVMin: 44.8, packV: 51.2, packVMax: 57.6, etaInv: 0.95, runM: 6, bus: "LV" }).cable.mm2 > 35);
});

test("backup (EPS) side: 5 kW single phase → 32 A MCB, 40 A 30 mA RCCB, 32 A changeover; none without a backup port", () => {
  const e = epsSide(hyb5, { units: 1, runM: 5, grid: true })!;
  assert.equal(e.mcbA, 32); // 5000 / 230 × 1.25 = 27.2 A
  assert.match(e.mcb, /^2-pole MCB 32 A, C-curve/);
  assert.match(e.rccb, /^2-pole RCCB 40 A, 30 mA, Type A/);
  assert.match(e.changeover!, /^Manual bypass changeover 2-pole 32 A, on-load/);
  assert.equal(e.cable.mm2, 6);
  assert.equal(epsSide(hyb5, { units: 1, runM: 5, grid: false })!.changeover, null, "off-grid: nothing to bypass to");
  assert.equal(epsSide({ ...hyb5, backup: { ...hyb5.backup!, port: "none" } }, { units: 1, runM: 5, grid: true }), null);
  assert.equal(epsSide(dual, { units: 1, runM: 5, grid: true }), null);
  assert.match(epsSide(hv10, { units: 1, runM: 5, grid: true })!.mcb, /^4-pole MCB 20 A/); // 10 kW / 690 V × 1.25 = 18.1 A
});

test("power: charge / discharge = the smaller of the inverter port and the pack; efficiencies by coupling", () => {
  const p = batteryPower(lfp100, { series: 1, parallel: 1 }, hyb5);
  assert.ok(near(p.chargeKw, 2.56, 1e-9), "pack 50 A × 51.2 V"); // below the inverter's 5 kW
  assert.ok(near(p.dischargeKw, 4.864, 1e-9), "pack 100 A × 51.2 V × 0.95");
  assert.equal(batteryPower(lfp100, { series: 1, parallel: 3 }, hyb5).dischargeKw, 5, "inverter limit");
  assert.deepEqual(storageEff({ coupling: "AC" }, { rtePct: 81 }), { ch: 0.95, bc: 0.9, bd: 0.9, inv: 0.95 });
  assert.equal(storageEff(hyb5, lfp100).ch, 0.97);
});

// ---------------------------------------------------------------- evaluate() integration

test("evaluate: battery checks, cables, protection, earthing and BOM are merged; simulation and storage losses come with an estimate", () => {
  const r = evaluate(hybrid(hyb5, lfp100), ctx());
  const b = r.battery!;
  for (const c of b.checks) assert.ok(r.checks.some((x) => x.title === c.title && x.detail === c.detail), c.title);
  assert.deepEqual(r.cables.slice(-2).map((c) => c.label), ["Battery DC", "Backup (EPS) AC"]);
  assert.match(r.protection.batteryBreaker!, /160 A/);
  assert.ok(r.protection.backupMcb && r.protection.backupRccb && r.protection.changeover);
  assert.ok(r.earthing[1].connects.some((x) => /Battery rack/.test(x)));
  const items = r.bom.map((x) => x.item);
  assert.equal(items[1], "Hybrid inverter");
  assert.match(r.bom[1].spec, /battery LV 40–60 V · backup 5 kW$/);
  const at = items.indexOf("DCDB & ACDB");
  assert.deepEqual(items.slice(at + 1, at + 10), ["Battery", "Battery rack / cabinet", "Battery DC cable", "Battery DC breaker / fuse", "BMS communication cable", "Backup (EPS) DB", "Bypass changeover switch", "Backup AC cable", "Earthing"]);
  assert.equal(r.bom[at + 1].qty, 2);
  assert.equal(r.bom[at + 3].qty, 5); // ceil(2 × 2 m × 1.1)
  // simulation on the design's P50 profile: PV in = Σ profile × kWp × ½ h × days
  assert.ok(b.sim);
  const y = adjustedYield(E, r)!;
  const pv = pvSlots(y.detail!.profile, r.dcKwp, 5);
  const days = E.months.map((m) => m.days);
  assert.ok(near(b.sim!.annual.pvKwh, pv.reduce((s, d, m) => s + d.reduce((a, x) => a + x, 0) * days[m], 0), 1e-6));
  // the profile is before the 2 % unavailability: a little above the P50
  assert.ok(b.sim!.annual.pvKwh > y.p50 && b.sim!.annual.pvKwh < y.p50 * 1.03, `${b.sim!.annual.pvKwh} vs P50 ${y.p50}`);
  assert.equal(b.sim!.months.length, 12);
  assert.ok(b.sim!.annual.pvKwh > 6000 && b.sim!.annual.pvKwh < 9000, `${b.sim!.annual.pvKwh}`);
  assert.equal(b.load.source, "design");
  assert.equal(b.backup.cuts, "18:30–20:00");
  assert.ok(b.sim!.annual.solarFractionPct > b.sim!.noBattery.solarFractionPct);
  assert.deepEqual(b.storageLosses.map((x) => x.key), ["split", "chargerLoss", "dSoc", "batteryLoss", "invLoss", "unused", "curtailed", "unserved"]);
  // never changes the PV P50: the chain ends at E_Grid with the same value as without the battery
  const og = evaluate(suggestDesign(groups, mod, hyb5), ctx());
  assert.deepEqual(r.chain, og.chain);
  assert.deepEqual(r.losses, og.losses, "storage items stay out of the PV loss list");
  assert.ok(b.life.years > 5 && b.life.years <= 15);
  assert.ok(b.info.clearDayPvKwh! > 20 && b.info.dischargeHoursCritical > 7);
  // without an estimate: no simulation, but sizing and checks
  const n = evaluate(hybrid(hyb5, lfp100), ctx(null)).battery!;
  assert.equal(n.sim, null);
  assert.deepEqual(n.storageLosses, []);
  assert.ok(titles(n.checks).includes("Battery: simulation needs the energy estimate"));
  assert.equal(n.life.limitedBy, "calendar");
});

test("evaluate: monthly units come from the design, then the survey, then the savings inputs, else PV-equal with a warning", () => {
  const d = hybrid(hyb5, lfp100);
  const noLoad = { ...d, load: undefined };
  assert.equal(evaluate(noLoad, ctx(E, { phase: 1, sanctionedKw: 5, monthlyUnits: 450 })).battery!.load.monthlyUnits, 450);
  assert.equal(evaluate(noLoad, { ...ctx(E, { phase: 1, sanctionedKw: 5 }), monthlyUnits: 220 }).battery!.load.source, "finance");
  const pvEq = evaluate(noLoad, ctx(E, { phase: 1, sanctionedKw: 5 })).battery!;
  assert.equal(pvEq.load.source, "pv-equal");
  assert.ok(titles(pvEq.checks, "warn").includes("Battery: consumption unknown"));
  // the survey's backup block sets the need when the design has none
  const sv = evaluate({ ...noLoad, backup: undefined }, ctx(E, { phase: 1, sanctionedKw: 5, backup: { cutsPerDay: 2, cutHoursPerDay: 3, cutTimes: ["NIGHT"], backupHoursWanted: 6, criticalLoadW: 500, criticalLoads: [], existingInverterBattery: null, existingDg: null, batteryLocation: null, batteryToInverterM: null } })).battery!;
  assert.deepEqual([sv.backup.criticalKw, sv.backup.hours, sv.backup.cuts], [0.5, 6, "00:30–03:30"]);
});

test("off-grid: no grid, no net meter; PCU with tubular lead-acid; unserved load reported", () => {
  const d = hybrid(pcu, tub150, {
    inverter: pcu, systemType: "OFF_GRID", inverterCount: 1,
    battery: { id: null, spec: tub150, series: 4, parallel: 2, strategy: "BACKUP", runM: 2 },
  });
  const r = evaluate(d, ctx());
  const b = r.battery!;
  assert.equal(b.sim!.annual.importKwh, 0);
  assert.equal(b.sim!.annual.exportKwh, 0);
  assert.equal(b.backup.cuts, "off-grid");
  assert.equal(b.sim!.outageSlots.length, 0);
  assert.ok(r.bom.some((x) => x.item === "Energy meter") && !r.bom.some((x) => x.item.startsWith("Net meter")));
  assert.equal(r.bom[1].item, "Solar PCU (off-grid inverter)");
  assert.equal(r.protection.changeover, undefined, "nothing to bypass to");
  assert.ok(titles(b.checks).some((t) => t === "Battery: off-grid supply" || t === "Battery: load not met off-grid"));
  assert.ok(!titles(b.checks).includes("Battery: net metering"));
  assert.ok(titles(b.checks, "ok").includes("Battery: ventilation"));
});

test("a solar PCU on a hybrid system never exports: surplus with a full battery is unused, and it says so", () => {
  const d = hybrid(pcu, tub150, { inverter: pcu, battery: { id: null, spec: tub150, series: 4, parallel: 2, strategy: "BACKUP", runM: 2 } });
  const b = evaluate(d, ctx()).battery!;
  assert.equal(b.sim!.annual.exportKwh, 0);
  assert.ok(b.sim!.annual.unusedKwh > 0);
  assert.ok(titles(b.checks).includes("Battery: PCU does not export"));
  assert.ok(!titles(b.checks).includes("Battery: net metering"));
  assert.ok(b.storageLosses.find((x) => x.key === "unused")!.pct > 0);
});

test("inverterBomItem: grid-tie unchanged, hybrid and PCU labelled", () => {
  assert.deepEqual(inverterBomItem(dual), { item: "Grid-tie inverter", extra: "" });
  assert.equal(inverterBomItem(hyb5).item, "Hybrid inverter");
  assert.equal(inverterBomItem(pcu).item, "Solar PCU (off-grid inverter)");
});

test("pvSlots: the 05:00–19:00 profile lands on the right half-hours, scaled by kWp and capped at the AC rating", () => {
  const prof = Array.from({ length: 12 }, () => PROFILE_HOURS.map((h) => (h === 12 ? 1.2 : h === 6 ? 0.1 : 0)));
  const s = pvSlots(prof, 5, 5);
  assert.equal(s[0][24], 2.5, "noon: min(1.2 × 5, 5 kW) × ½ h");
  assert.equal(s[0][12], 0.25);
  assert.equal(s[0].reduce((a, x) => a + x, 0), 2.75);
});

test("evaluateBattery directly: the same result as through evaluate (for the editor's live card)", () => {
  const d = hybrid(hyb5, lfp100);
  const r = evaluate(d, ctx(null));
  const b = evaluateBattery({ ...d, battery: d.battery! }, { systemType: "HYBRID", inv: hyb5, nInv: 1, dcKwp: r.dcKwp, profile: null });
  assert.deepEqual(b.result.checks, r.battery!.checks);
});
