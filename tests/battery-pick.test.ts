// Hybrid + battery, WP3: picking a Library battery for the inverter, and the editor's system-type switch
// (lib/engineering/battery-pick.ts). Switching back to on-grid must leave a design identical to one saved before batteries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultBatteries, defaultHybridInverters, defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { evaluate, orientationGroups, suggestDesign } from "@/lib/engineering/calc";
import { batteryFits, pickBattery, switchSystem, type SwitchContext } from "@/lib/engineering/battery-pick";
import { engineeringSchema } from "@/lib/engineering/schema";
import { defaultBackup, supplyFromPayload } from "@/lib/engineering/supply";
import { estimateEnergy } from "@/lib/energy/model";

const D2R = Math.PI / 180;
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const KOL = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const south = Array.from({ length: 10 }, () => facing(180, 15));
const { groups } = orientationGroups(south, 0);
const E = estimateEnergy({ ...KOL, panels: south.map((normal) => ({ normal, uc: 25 })), shadeAt: () => south.map(() => 0) });
const mod = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const withIds = <T,>(list: T[], p: string) => list.map((spec, i) => ({ id: `${p}${i}`, spec }));
const gridTie = withIds(defaultInverters(), "inv");
const hybrids = withIds(defaultHybridInverters(), "hy");
const batteries = withIds(defaultBatteries(), "bat");
const hyb5 = hybrids.find((i) => i.spec.acKw === 5 && i.spec.topology === "hybrid")!.spec;
const hv10 = hybrids.find((i) => i.spec.battery?.bus === "HV")!.spec;
const pcu = hybrids.find((i) => i.spec.topology === "off-grid-pcu")!.spec;
const dual = gridTie.find((i) => i.spec.model === "MIN 5000TL-X")!;
const need = defaultBackup(null); // 1 kW for 4 h

test("battery fit: same bus and a chemistry the inverter charges; a grid-tie inverter takes none", () => {
  const lfp = batteries.find((b) => b.spec.model.startsWith("LFP 48 V 100"))!.spec;
  const tub = batteries.find((b) => b.spec.chem === "LEAD_ACID_TUBULAR")!.spec;
  const hvm = batteries.find((b) => b.spec.bus === "HV")!.spec;
  assert.equal(batteryFits(lfp, hyb5), true);
  assert.equal(batteryFits(hvm, hyb5), false, "HV module on a 48 V input");
  assert.equal(batteryFits(lfp, hv10), false);
  assert.equal(batteryFits(hvm, hv10), true);
  assert.equal(batteryFits(lfp, pcu), false, "the PCU charges lead-acid only");
  assert.equal(batteryFits(tub, pcu), true);
  assert.equal(batteryFits(lfp, dual.spec), false);
});

test("battery pick: the smallest bank that meets the need, fewest modules, lithium first; none for a grid-tie inverter", () => {
  const a = pickBattery(batteries, hyb5, need)!;
  assert.equal(a.spec.chem, "LFP");
  assert.equal(a.spec.bus, "LV");
  assert.equal(a.spec.kwh, 10.24, "1 × 10.24 kWh rather than 2 × 5.12 kWh: same energy, fewer modules");
  assert.equal(pickBattery(batteries, pcu, need)!.spec.chem, "LEAD_ACID_TUBULAR");
  assert.equal(pickBattery(batteries, hv10, need)!.spec.bus, "HV");
  assert.equal(pickBattery(batteries, dual.spec, need), null);
  assert.equal(pickBattery([], hyb5, need), null);
});

test("system switch: on-grid → hybrid picks a hybrid inverter of the site's phase and a battery; back to on-grid drops every battery key", () => {
  const onGrid = suggestDesign(groups, mod, { ...dual.spec, id: dual.id }, 1);
  const before = JSON.stringify(onGrid);
  const supply = supplyFromPayload({ electrical: { connectionPhase: "SINGLE", averageMonthlyUnitsKwh: 300 }, system: { type: "HYBRID" }, backup: { backupHoursWanted: 6, criticalLoadW: 500, batteryToInverterM: 3 } });
  const c: SwitchContext = { inverters: [...gridTie, ...hybrids], batteries, supply, financeUnits: 250 };
  const h = switchSystem(structuredClone(onGrid), "HYBRID", c).design;
  assert.equal(h.systemType, "HYBRID");
  assert.equal(h.inverter.topology, "hybrid");
  assert.equal(h.inverter.phase, 1);
  assert.ok(h.inverterId?.startsWith("hy"));
  assert.deepEqual([h.backup!.criticalKw, h.backup!.hours], [0.5, 6], "the survey's backup need");
  assert.equal(h.load!.monthlyUnits, 300, "the survey's units before the savings inputs");
  assert.ok(h.battery && batteryFits(h.battery.spec, h.inverter));
  assert.equal(h.battery!.runM, 3, "the survey's battery-to-inverter distance");
  assert.equal(h.battery!.strategy, "BACKUP");
  // it saves (the PUT validates with engineeringSchema) and evaluates with a battery block
  const saved = engineeringSchema.safeParse(JSON.parse(JSON.stringify(h)));
  assert.ok(saved.success, JSON.stringify(saved.error?.issues?.slice(0, 3)));
  const r = evaluate(h, { ...KOL, energy: E, panelsAvailable: 10, supply });
  assert.ok(r.battery && r.battery.backupHoursGuaranteed >= 6 - 0.05, `${r.battery?.backupHoursGuaranteed}`);
  assert.equal(r.battery!.load.source, "design");

  // back to on-grid: no battery keys at all; the inverter stays as chosen
  const back = switchSystem(h, "ON_GRID", c);
  for (const k of ["systemType", "battery", "backup", "load", "exportLimitKw"]) assert.ok(!(k in back.design), k);
  assert.equal(evaluate(back.design, { ...KOL, energy: E, panelsAvailable: 10, supply }).battery, undefined);
  // and hybrid again: the same battery comes back
  const again = switchSystem(back.design, "HYBRID", c, back.kept).design;
  assert.deepEqual(again.battery, h.battery);
  assert.deepEqual(again.backup, h.backup);

  // an on-grid design switched to on-grid is untouched
  assert.equal(JSON.stringify(switchSystem(structuredClone(onGrid), "ON_GRID", c).design), before);
});

test("system switch: savings-input units when the survey has none; off-grid has no export limit; no hybrid in the Library keeps the inverter", () => {
  const onGrid = suggestDesign(groups, mod, { ...dual.spec, id: dual.id }, 1);
  const c: SwitchContext = { inverters: [...gridTie, ...hybrids], batteries, supply: null, financeUnits: 250 };
  const h = switchSystem({ ...structuredClone(onGrid), exportLimitKw: 0 }, "OFF_GRID", c).design;
  assert.equal(h.load!.monthlyUnits, 250);
  assert.ok(!("exportLimitKw" in h));
  assert.deepEqual([h.backup!.criticalKw, h.backup!.hours], [1, 4], "portal defaults");
  const none = switchSystem(structuredClone(onGrid), "HYBRID", { ...c, inverters: gridTie }).design;
  assert.equal(none.inverterId, dual.id, "nothing to switch to: the inverter stays and the checks say why");
  assert.equal(none.battery, undefined);
  const r = evaluate(none, { ...KOL, energy: E, panelsAvailable: 10 });
  assert.ok(r.checks.some((x) => x.level !== "ok" && /battery/i.test(x.title)), r.checks.map((x) => x.title).join(" | "));
});
