// Hybrid + battery, WP1: data model, Library (batteries, hybrid inverter fields), seeding and the survey link.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "@/lib/db";
import { defaultBatteries, defaultHybridInverters, defaultInverters, defaultModules, GENERIC_NOTE } from "@/lib/engineering/catalog";
import { evaluate, orientationGroups, rankInverters, suggestDesign } from "@/lib/engineering/calc";
import { batterySpecSchema, engineeringSchema, inverterSpecSchema, isEquipmentKind, ratingFor, specSchemaFor } from "@/lib/engineering/schema";
import { batteryRows, batterySeedRows, ensureCatalog, listEquipment } from "@/lib/engineering/store";
import { criticalKwFrom, defaultBackup, defaultLoad, siteBackupFrom, supplyFromPayload } from "@/lib/engineering/supply";
import { takesBattery, type BatteryResult, type BatterySpec, type EngineeringDesign, type InverterSpec } from "@/lib/engineering/types";

after(async () => { await db.$disconnect(); });

const D2R = Math.PI / 180;
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const mod = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const dual = defaultInverters().find((i) => i.model === "MIN 5000TL-X")!;
const hyb5 = defaultHybridInverters().find((i) => i.acKw === 5)!;
const lfp100 = defaultBatteries().find((b) => b.model.startsWith("LFP 48 V 100"))!;
const south = orientationGroups([...Array(9)].map(() => facing(180, 15)), 0).groups;
const NEW_KEYS = ["systemType", "battery", "backup", "load", "exportLimitKw"] as const;

// ---------------------------------------------------------------- batteries

test("batterySpecSchema accepts every generic seed battery unchanged, and rejects nomV 0", () => {
  for (const b of defaultBatteries()) {
    const r = batterySpecSchema.safeParse(b);
    assert.ok(r.success, `${b.model}: ${r.success ? "" : r.error.issues[0]?.message}`);
    assert.deepEqual(r.data, b, `${b.model} is stored as given`);
    assert.equal(b.source, "generic");
    assert.equal(b.note, GENERIC_NOTE);
    assert.equal(b.make, "Generic", "no brand specs in the seeds");
  }
  assert.equal(batterySpecSchema.safeParse({ ...lfp100, nomV: 0 }).success, false);
  // energy must agree with V × Ah (a typo of 51.2 kWh for 5.12 is caught)
  assert.equal(batterySpecSchema.safeParse({ ...lfp100, kwh: 51.2 }).success, false);
  // voltages in order, temperatures in order, bounded values
  assert.equal(batterySpecSchema.safeParse({ ...lfp100, vMin: 60 }).success, false);
  assert.equal(batterySpecSchema.safeParse({ ...lfp100, tempMinC: 50, tempMaxC: 20 }).success, false);
  assert.equal(batterySpecSchema.safeParse({ ...lfp100, rtePct: 40 }).success, false);
  assert.equal(batterySpecSchema.safeParse({ ...lfp100, chem: "NiCd" }).success, false);
  assert.equal(batterySpecSchema.safeParse({ ...lfp100, cycles: 6000.5 }).success, false);
});

test("seed batteries: the plan's typical values (5.12 kWh LFP rack, tubular 12 V 150 Ah C10 at 50 % depth)", () => {
  const [a, b, hv, t150, t200] = defaultBatteries();
  assert.deepEqual([a.kwh, a.maxChargeA, a.maxDischargeA, a.dodPct, a.rtePct, a.cycles, a.cyclesAtDodPct, a.parallelMax, a.bus], [5.12, 50, 100, 90, 95, 6000, 80, 15, "LV"]);
  assert.deepEqual([b.kwh, b.maxChargeA, b.maxDischargeA], [10.24, 100, 200]);
  assert.deepEqual([hv.kwh, hv.bus, hv.seriesMax, hv.parallelMax], [2.56, "HV", 8, 1]);
  assert.deepEqual([t150.kwh, t150.vMin, t150.vMax, t150.dodPct, t150.maxChargeA, t150.rtePct, t150.bms, t150.ventilation], [1.8, 10.5, 14.4, 50, 15, 80, false, true]);
  assert.equal(t200.kwh, 2.4);
});

test("Library kinds: battery is a third kind; rating is the module's nominal Wh", () => {
  assert.ok(isEquipmentKind("battery") && isEquipmentKind("module") && isEquipmentKind("inverter"));
  assert.ok(!isEquipmentKind("generator") && !isEquipmentKind(null));
  assert.equal(specSchemaFor("battery"), batterySpecSchema);
  assert.equal(ratingFor("battery", lfp100), 5120);
  assert.equal(ratingFor("module", mod), 550);
  assert.equal(ratingFor("inverter", dual), 5000);
});

// ---------------------------------------------------------------- inverters

test("an old InverterSpec JSON still validates, unchanged and grid-tie", () => {
  for (const inv of defaultInverters()) {
    const r = inverterSpecSchema.safeParse(JSON.parse(JSON.stringify(inv)));
    assert.ok(r.success, inv.model);
    assert.deepEqual(r.data, inv, `${inv.model}: no keys added`);
    assert.equal(takesBattery(r.data as InverterSpec), false);
  }
});

test("hybrid inverters: seeds validate with battery input and backup output; a hybrid without battery values is refused", () => {
  const hy = defaultHybridInverters();
  assert.deepEqual(hy.map((i) => `${i.acKw}${i.phase === 3 ? "-3p" : ""}:${i.topology}:${i.battery!.bus}`), ["3:hybrid:LV", "5:hybrid:LV", "6:hybrid:LV", "8:hybrid:LV", "10-3p:hybrid:HV", "3:off-grid-pcu:LV"]);
  for (const i of hy) {
    const r = inverterSpecSchema.safeParse(i);
    assert.ok(r.success, `${i.model}: ${r.success ? "" : r.error.issues[0]?.message}`);
    assert.deepEqual(r.data, i);
    assert.ok(takesBattery(i));
    assert.equal(i.make, "Generic");
    assert.equal(i.note, GENERIC_NOTE);
  }
  assert.deepEqual([hyb5.battery!.vMin, hyb5.battery!.vMax, hyb5.battery!.maxChargeA, hyb5.battery!.maxDischargeKw, hyb5.backup!.kw, hyb5.backup!.switchMs], [40, 60, 120, 5, 5, 4]);
  const pcu = hy.find((i) => i.topology === "off-grid-pcu")!;
  assert.deepEqual([pcu.exportLimit, pcu.backup!.switchMs, pcu.battery!.chems.includes("LFP")], [false, 15, false]);
  // hybrid but no battery values
  const { battery: _b, ...noBat } = hyb5;
  assert.equal(inverterSpecSchema.safeParse(noBat).success, false);
  // battery window upside down
  assert.equal(inverterSpecSchema.safeParse({ ...hyb5, battery: { ...hyb5.battery!, vMin: 70 } }).success, false);
  assert.equal(inverterSpecSchema.safeParse({ ...hyb5, topology: "battery-ish" }).success, false);
});

test("inverter ranking: a hybrid listed first is never preferred for an on-grid design; a hybrid design prefers hybrids", () => {
  // the Library lists makes A→Z, so "Generic" hybrids come before "Growatt" with an equal score
  const list = [...defaultHybridInverters(), ...defaultInverters()].map((spec, i) => ({ id: String(i), spec }));
  for (const kwp of [3, 5.5, 6.6, 9, 11]) {
    const top = rankInverters(list, kwp, 1);
    assert.equal(takesBattery(top[0].spec), false, `${kwp} kWp on-grid: ${top[0].spec.model}`);
    assert.deepEqual(top.filter((x) => !takesBattery(x.spec)).map((x) => x.spec.model), rankInverters(list.filter((x) => !takesBattery(x.spec)), kwp, 1).map((x) => x.spec.model), "grid-tie order unchanged");
    assert.equal(takesBattery(rankInverters(list, kwp, 1, "HYBRID")[0].spec), true, `${kwp} kWp hybrid`);
  }
  assert.equal(rankInverters(list, 5.5, 1, "HYBRID")[0].spec.model, hyb5.model);
});

// ---------------------------------------------------------------- saved designs

test("an engineeringSchema design without a battery still validates and gains no new keys", () => {
  const d = suggestDesign(south, mod, dual);
  const r = engineeringSchema.safeParse(JSON.parse(JSON.stringify(d)));
  assert.ok(r.success, r.success ? "" : r.error.issues[0]?.message);
  for (const k of NEW_KEYS) assert.ok(!(k in r.data), `no ${k}`);
  // the parsed design evaluates exactly like the original (on-grid behaviour unchanged)
  const ctx = { lat: 22.57, lng: 88.36, northOffsetDeg: 0, energy: null, panelsAvailable: 9 };
  assert.deepEqual(evaluate(r.data as EngineeringDesign, ctx), evaluate(d, ctx));
});

test("a hybrid design with a battery bank, backup need and load validates; bad banks are refused", () => {
  const d = {
    ...suggestDesign(south, mod, hyb5),
    systemType: "HYBRID",
    battery: { id: null, spec: lfp100, series: 1, parallel: 2, strategy: "BACKUP", runM: 2, reservePct: null, tempC: 30 },
    backup: { criticalKw: 1, hours: 4, cutsPerDay: 1, cutHoursPerDay: 1.5, cutTimes: ["EVENING"], epsRunM: 5 },
    load: { monthlyUnits: 300, shape: "RESIDENTIAL", seasonal: true },
    exportLimitKw: null,
  };
  const r = engineeringSchema.safeParse(JSON.parse(JSON.stringify(d)));
  assert.ok(r.success, r.success ? "" : r.error.issues[0]?.message);
  assert.equal(r.data.systemType, "HYBRID");
  assert.deepEqual(r.data.battery?.spec, lfp100);
  assert.equal(r.data.battery?.parallel, 2);
  assert.deepEqual(r.data.backup?.cutTimes, ["EVENING"]);
  const bad = (patch: object) => engineeringSchema.safeParse(JSON.parse(JSON.stringify({ ...d, ...patch }))).success;
  assert.equal(bad({ battery: { ...d.battery, parallel: 0 } }), false);
  assert.equal(bad({ battery: { ...d.battery, series: 40 } }), false);
  assert.equal(bad({ battery: { ...d.battery, strategy: "PEAK" } }), false);
  assert.equal(bad({ battery: { ...d.battery, socMinPct: 50, socMaxPct: 40 } }), false);
  assert.equal(bad({ battery: { ...d.battery, spec: { ...lfp100, nomV: 0 } } }), false);
  assert.equal(bad({ backup: { ...d.backup, criticalKw: 0 } }), false);
  assert.equal(bad({ systemType: "SOLAR" }), false);
});

// ---------------------------------------------------------------- survey link

const payload = (over: Record<string, unknown> = {}) => ({
  system: { type: "HYBRID", capacityKw: 5, structureRequired: "STANDARD" },
  electrical: { earthingSurface: "SOIL", lightningArrester: "STANDARD", dbToRoofDistanceM: 8, connectionPhase: "SINGLE", sanctionedLoadKw: 5, discom: "WBSEDCL", averageMonthlyUnitsKwh: 300 },
  ...over,
});

test("projectSupply mapping: HYBRID, monthly units and phase from the survey payload", () => {
  const s = supplyFromPayload(payload());
  assert.deepEqual(s, { phase: 1, sanctionedKw: 5, discom: "WBSEDCL", systemType: "HYBRID", monthlyUnits: 300, backup: null });
  // an old payload (no backup block, on-grid) reads exactly as before for phase and sanctioned load
  const old = supplyFromPayload(payload({ system: { type: "ON_GRID", capacityKw: 3, structureRequired: "STANDARD" } }))!;
  assert.deepEqual([old.phase, old.sanctionedKw, old.discom, old.systemType, old.backup], [1, 5, "WBSEDCL", "ON_GRID", null]);
  // three phase, units unknown
  const t = supplyFromPayload(payload({ electrical: { connectionPhase: "THREE", sanctionedLoadKw: null, averageMonthlyUnitsKwh: null } }))!;
  assert.deepEqual([t.phase, t.sanctionedKw, t.monthlyUnits], [3, null, null]);
  // nothing known, or not a payload at all
  assert.equal(supplyFromPayload(null), null);
  assert.equal(supplyFromPayload("x"), null);
  assert.equal(supplyFromPayload({ electrical: { connectionPhase: null } }), null);
  // a bad value is ignored, not trusted
  const w = supplyFromPayload(payload({ system: { type: "SOLAR" }, electrical: { connectionPhase: "TWO", sanctionedLoadKw: -2, averageMonthlyUnitsKwh: "300" } }));
  assert.equal(w, null);
});

test("survey backup block: cleaned; critical load from the total or the list; defaults when unknown", () => {
  const b = siteBackupFrom({
    cutsPerDay: 2, cutHoursPerDay: 3, cutTimes: ["EVENING", "NIGHT", "EVENING", "LUNCH"], backupHoursWanted: 6, criticalLoadW: null,
    criticalLoads: [{ what: "Fan", watts: 75, qty: 4, hours: 6 }, { what: "Fridge", watts: 200, qty: 1, hours: 8 }, { what: "", watts: 10, qty: 1, hours: 1 }, { what: "Bad", watts: -5, qty: 1, hours: 1 }],
    existingInverterBattery: true, existingDg: "no", batteryLocation: "  Stair room  ", batteryToInverterM: 3,
  })!;
  assert.deepEqual(b.cutTimes, ["EVENING", "NIGHT"]);
  assert.equal(b.criticalLoads.length, 2);
  assert.deepEqual([b.existingInverterBattery, b.existingDg, b.batteryLocation, b.batteryToInverterM], [true, null, "Stair room", 3]);
  assert.equal(criticalKwFrom(b), 0.5); // 4 × 75 W + 200 W
  const s = supplyFromPayload(payload({ backup: b }))!;
  assert.deepEqual(s.backup, b);
  // the design's starting backup need: from the survey …
  assert.deepEqual(defaultBackup(b), { criticalKw: 0.5, hours: 6, criticalLoads: b.criticalLoads, epsRunM: 5, cutsPerDay: 2, cutHoursPerDay: 3, cutTimes: ["EVENING", "NIGHT"] });
  assert.equal(defaultBackup({ ...b, criticalLoadW: 1200 }).criticalKw, 1.2);
  // … else the portal defaults: 1 kW for 4 h, one 1.5 h evening cut
  assert.deepEqual(defaultBackup(null), { criticalKw: 1, hours: 4, epsRunM: 5, cutsPerDay: 1, cutHoursPerDay: 1.5, cutTimes: ["EVENING"] });
  assert.equal(siteBackupFrom({}), null);
  assert.equal(siteBackupFrom([1, 2]), null);
  assert.deepEqual(defaultLoad(s), { monthlyUnits: 300, shape: "RESIDENTIAL", seasonal: true });
  assert.deepEqual(defaultLoad(null), { monthlyUnits: null, shape: "RESIDENTIAL", seasonal: true });
});

// ---------------------------------------------------------------- seeding and viewer rows

test("battery seed: adds the generic hybrids and batteries that are not in the list yet", () => {
  const all = batterySeedRows([]);
  assert.equal(all.filter((r) => r.kind === "inverter").length, 6);
  assert.equal(all.filter((r) => r.kind === "battery").length, 5);
  assert.ok(all.every((r) => r.seeded));
  assert.deepEqual(all.filter((r) => r.kind === "battery").map((r) => r.rating), [5120, 10240, 2560, 1800, 2400]);
  // one already there (any case) is not added twice; a module with the same name does not count
  const some = batterySeedRows([{ kind: "battery", make: "generic", model: "lfp 48 v 100 ah (rack)" }, { kind: "module", make: "Generic", model: "HV LFP module 2.56 kWh" }]);
  assert.equal(some.length, all.length - 1);
  assert.ok(!some.some((r) => r.model === "LFP 48 V 100 Ah (rack)"));
});

test("ensureCatalog seeds batteries once (AppSetting battery-seeded) and lists them by kind", async () => {
  const before = await db.appSetting.findUnique({ where: { key: "battery-seeded" } });
  await ensureCatalog();
  assert.ok(await db.appSetting.findUnique({ where: { key: "battery-seeded" } }), "flag set");
  const bats = await listEquipment<BatterySpec>("battery", true);
  for (const b of bats) assert.ok(batterySpecSchema.safeParse(b.spec).success, `${b.make} ${b.model} valid`);
  if (!before) {
    // first run on this database: every generic battery and hybrid inverter is there
    for (const b of defaultBatteries()) assert.ok(bats.some((x) => x.model === b.model && x.seeded), b.model);
    const invs = await listEquipment<InverterSpec>("inverter", true);
    for (const i of defaultHybridInverters()) assert.ok(invs.some((x) => x.model === i.model && takesBattery(x.spec)), i.model);
  }
  // modules and inverters are not listed as batteries
  assert.ok(bats.every((b) => typeof b.spec.chem === "string"));
});

test("viewer rows: none for an on-grid design; battery, backup and solar fraction for a hybrid", () => {
  const d = suggestDesign(south, mod, dual);
  assert.deepEqual(batteryRows(d, {}), []);
  const battery = { id: null, spec: lfp100, series: 1, parallel: 2, strategy: "BACKUP" as const, runM: 2 };
  const res = { nomKwh: 10.24, usableKwh: 8.7, backupHoursGuaranteed: 4.04, backupHoursFull: 8.1, sim: { annual: { solarFractionPct: 71.6 } } } as unknown as BatteryResult;
  assert.deepEqual(batteryRows({ battery }, {}), [], "no rows before the battery is worked out");
  const rows = batteryRows({ battery, backup: { criticalKw: 1, hours: 4 } }, { battery: res });
  assert.deepEqual(rows.map((r) => r.label), ["Battery", "Backup", "Solar fraction"]);
  assert.match(rows[0].value, /^2 × Generic LFP 48 V 100 Ah \(rack\) \(1 in series × 2 in parallel\) · 10\.2 kWh, 8\.7 kWh usable · Lithium \(LFP\)$/);
  assert.match(rows[1].value, /^About 4–8\.1 hours for 1 kW/);
  assert.match(rows[2].value, /^72 % of the electricity used comes from solar/);
});
