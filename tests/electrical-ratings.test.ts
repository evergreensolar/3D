// Ratings beyond the home sizes, several inverters, unequal strings, module voltage limit, backup hours: the drawings,
// tables, warnings and material list must show devices that carry the design's own currents and voltages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultBatteries, defaultHybridInverters, defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { evaluate, orientationGroups, stringLimits, suggestDesign } from "@/lib/engineering/calc";
import { batteryCable, epsSide, suggestBattery } from "@/lib/engineering/battery";
import { buildSld, sldSvgString } from "@/lib/engineering/sld";
import { buildConnection } from "@/lib/engineering/connection";
import { parsePvsyst } from "@/lib/engineering/pvsyst";
import { ESTIMATE_COLUMNS, evaluateSaved } from "@/lib/engineering/yield";
import { cableByCurrent, stringsOnMppts, AC_CABLE_FLEX_BIG } from "@/lib/engineering/ratings";
import { electricalOf } from "@/lib/erp/final-package";
import type { DesignBackup, EngineeringDesign, InverterSpec, ModuleSpec } from "@/lib/engineering/types";

const D2R = Math.PI / 180;
const south = (n: number) => orientationGroups(Array.from({ length: n }, () => [0, Math.cos(12 * D2R), Math.sin(12 * D2R)] as [number, number, number]), 0).groups;
const ctx = (n: number) => ({ lat: 22.57, lng: 88.36, northOffsetDeg: 0, energy: null, panelsAvailable: n });
const mod = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const inv = (model: string) => defaultInverters().find((i) => i.model === model)!;
/** An invented 100 kW inverter: 160 A, 10 MPPT × 2 strings, 1100 V. */
const big: InverterSpec = { ...inv("SG20RT"), make: "Sample", model: "100K", acKw: 100, maxAcA: 160, nomAcA: undefined, maxDcV: 1100, mpptMinV: 200, mpptMaxV: 1000, startV: 200, mpptCount: 10, stringsPerMppt: 2, maxInputA: 32, maxIscA: 45, maxDcKw: 150, nomDcV: 600 };
/** `lens[k]`: panels in each string of MPPT k. */
const strung = (i: InverterSpec, lens: number[][], o: Partial<EngineeringDesign> = {}, m: ModuleSpec = mod, count = 1) => {
  const n = lens.flat().reduce((a, b) => a + b, 0), groups = south(n);
  const d = { ...suggestDesign(groups, m, i, count), ...o };
  d.mppts = Array.from({ length: i.mpptCount * count }, (_, k) => ({ strings: (lens[k] ?? []).map((c) => ({ segments: [{ group: "A", count: c }] })) }));
  return { d, r: evaluate(d, ctx(n)) };
};
const amps = (t: string) => Number(t.match(/ (\d+) A/)![1]);
const texts = (d: EngineeringDesign, r: ReturnType<typeof evaluate>) => buildConnection(d, r).shapes.flatMap((s) => (s.t === "text" ? [s.text] : []));

test("DC isolator and string fuses: rated for the cold-morning voltage above 1000 V", () => {
  const { r } = strung(big, [[20, 20], [20, 20]]);
  const v = 20 * stringLimits(mod, big, { minC: 5, maxAmbC: 42 }).vocCold;
  assert.ok(v > 1000 && v < 1100, `${v}`);
  assert.match(r.protection.dcIsolator, /, 1500 V DC/);
  assert.match(strung(big, [[18, 18]]).r.protection.dcIsolator, /, 1000 V DC/);
  assert.match(strung({ ...big, stringsPerMppt: 4, maxIscA: 60 }, [[20, 20, 20]]).r.protection.fuses!, /1500 V DC/);
});

test("DC isolator: five strings on one MPPT need more than 63 A", () => {
  const { r } = strung({ ...big, stringsPerMppt: 6, maxIscA: 90 }, [[15, 15, 15, 15, 15]]);
  const need = 1.25 * 5 * mod.isc;
  assert.ok(need > 63 && r.mppts[0].isolatorA >= need, `${r.mppts[0].isolatorA} A for ${need.toFixed(0)} A`);
  assert.ok(amps(r.protection.dcIsolator) >= need);
});

test("100 kW inverter: breaker, residual protection and cable carry 1.25 × 160 A; the drawings name an MCCB", () => {
  const { d, r } = strung(big, Array.from({ length: 10 }, () => [18]), { acCable: "al" });
  assert.match(r.protection.acMcb, /^4-pole MCCB 200 A/);
  assert.doesNotMatch(r.protection.rccb, /RCCB/); // no RCCB of this size: a relay on the breaker
  const c = r.cables[1], amp = r.cableOptions.ac.find((x) => x.mm2 === c.mm2)!.amp;
  assert.ok(amp >= 200, `${c.mm2} mm² carries ${amp} A`);
  assert.ok(!r.checks.some((x) => x.title === "AC cable too thin"));
  const mcbs = buildSld(d, r).items.flatMap((x) => (x.type === "sym" && x.kind === "mcb" ? [`${x.dev} ${x.label}`] : []));
  assert.deepEqual(mcbs, ["MCCB 200 A", "MCCB 200 A"]);
  assert.match(sldSvgString(buildSld(d, r)), />ELR</);
  assert.ok(texts(d, r).includes("MCCB 200 A 4P"));
  assert.ok(!texts(d, r).some((t) => /undefined|MCB {2}A/.test(t)));
  assert.ok(texts(d, r).includes(`3 pits · 4 / ${r.cables[3].mm2} mm² Cu`), "the drawing names the same earth wires as the table");
  // a thinner cable chosen by hand is refused
  assert.ok(evaluate({ ...d, acMm2: 70 }, ctx(180)).checks.some((x) => x.level === "fail" && x.title === "AC cable too thin"));
  // the earth wire follows the phase conductor (at least half of it)
  assert.ok(r.cables[3].mm2 >= (c.mm2 * 0.61) / 2);
});

test("two inverters: the breaker, residual protection, cable and busbar after the ACDB carry both", () => {
  const one = inv("MOD 10KTL3-X");
  const { d, r } = strung(one, [[9], [9], [9], [9]], { acCable: "al", acRunM: 20 }, mod, 2);
  const each = 1.25 * one.maxAcA, all = 2 * each;
  assert.equal(amps(r.protection.acMcb), 25);
  assert.ok(each <= 25 && all > 32);
  assert.ok(amps(r.protection.acMain!) >= all, r.protection.acMain);
  assert.ok(Number(r.protection.rccb.match(/RCCB (\d+) A/)![1]) >= amps(r.protection.acMain!));
  const main = r.cables.find((c) => c.label.startsWith("AC main cable"))!;
  assert.ok(main && main.designA >= all - 1e-9);
  assert.equal(r.cables[1].designA, each, "the cable of one inverter stays in its place");
  const mcbs = buildSld(d, r).items.flatMap((x) => (x.type === "sym" && x.kind === "mcb" ? [x.label] : []));
  assert.deepEqual(mcbs, ["25 A", "25 A", "50 A"]);
  const t = texts(d, r);
  assert.ok(t.includes("2 × MCB 25 A 4P") && t.includes("MCB 50 A 4P") && t.includes("415 V · 50 A"), t.filter((x) => /MCB|V ·/.test(x)).join(" | "));
  // material list: one AC cable run and one DCDB for each inverter, one common ACDB as drawn
  const q = (item: string) => r.bom.find((b) => b.item === item)?.qty;
  assert.deepEqual([q("AC cable"), q("DCDB"), q("ACDB")], [45, 2, 1]);
  // one inverter: nothing new
  const s = strung(one, [[9], [9]]).r;
  assert.equal(s.protection.acMain, undefined);
  assert.equal(s.cables.length, 5);
  assert.equal(s.bom.find((b) => b.item === "DCDB & ACDB")!.qty, 1);
});

test("unequal strings are written out: 13 + 12, not 2 × 13", () => {
  const { d, r } = strung(big, [[13, 12], [12]]);
  assert.equal(r.panelsUsed, 37);
  const boxes = buildSld(d, r).items.flatMap((x) => (x.type === "box" ? x.lines : []));
  assert.ok(boxes.some((l) => l.includes("13 + 12 modules")) && !boxes.some((l) => l.includes("× 13 ")), boxes.join(" | "));
  assert.ok(texts(d, r).includes("(13 + 12) + 1 × 12"));
  const e = strung(big, [[12, 12]]);
  assert.ok(texts(e.d, e.r).includes("2 × 12"));
});

test("voltage limit: a 1000 V module on an 1100 V inverter is judged by, and names, the module's limit", () => {
  const m1000 = { ...mod, maxSystemV: 1000 };
  const high = strung(big, [[20]], {}, m1000).r.checks.find((c) => c.title.includes("voltage too high"))!;
  assert.match(high.detail, /module's 1000 V limit/);
  const near = strung(big, [[19]], {}, m1000);
  assert.ok(near.r.mppts[0].vocCold > 950 && near.r.mppts[0].vocCold < 1000);
  assert.ok(near.r.checks.some((c) => c.level === "warn" && c.title.includes("close to the voltage limit")));
});

test("lead-acid backup hours use the lower capacity at a fast discharge, as the bank sizing does; LFP is unchanged", () => {
  const hyb = defaultHybridInverters().find((i) => i.acKw === 5)!;
  const run = (chem: string, backup: DesignBackup) => {
    const spec = defaultBatteries().find((b) => b.model.includes(chem))!;
    const d = suggestDesign(south(10), mod, hyb, 1, undefined, { systemType: "HYBRID", battery: spec });
    d.backup = backup; d.battery = suggestBattery(spec, hyb, backup);
    return evaluate(d, ctx(10));
  };
  // 2 kW from 4 × 2 of 150 Ah: 21.9 A a string, C10 is 15 A → 14.4 kWh × 0.70 × √0.80 × 0.95 × 0.85 ÷ 2 kW
  const fast = run("150 Ah", { criticalKw: 2, hours: 4 }).battery!;
  assert.ok(Math.abs(fast.backupHoursFull - (14.4 * 0.7 * Math.sqrt(0.8) * 0.95 * 0.85) / 2) < 1e-6, `${fast.backupHoursFull}`);
  // 1 kW from the same bank: 11 A a string, slower than C10 → the full energy
  const slow = run("150 Ah", { criticalKw: 1, hours: 4 }).battery!;
  assert.ok(Math.abs(slow.backupHoursFull - 14.4 * 0.7 * Math.sqrt(0.8) * 0.95) < 1e-6, `${slow.backupHoursFull}`);
  assert.equal(run("LFP 48 V 100", { criticalKw: 2, hours: 2 }).battery!.rateK, undefined);
  // a listed load: fans 4 h, router 12 h; the recommended bank is not called too small
  const list = run("LFP 48 V 100", { criticalKw: 0.315, hours: 12, criticalLoads: [{ what: "Fan", watts: 75, qty: 4, hours: 4 }, { what: "Router", watts: 15, qty: 1, hours: 12 }] });
  assert.ok(!list.checks.some((c) => c.title.includes("backup time short")));
  assert.match(list.checks.find((c) => c.title === "Battery: backup time")!.detail, /need 1\.38 kWh/);
});

test("battery cable and breaker carry the charge current when it is the larger one", () => {
  const o = { dischargeKw: 1, packVMin: 44.8, packV: 51.2, packVMax: 57.6, etaInv: 0.95, runM: 2, bus: "LV" as const };
  const c = batteryCable({ ...o, chargeKw: 5.12 }); // 100 A charging
  assert.ok(Math.abs(c.designA - 125) < 1e-9 && c.breakerA >= 125 && c.ampacityA >= c.breakerA);
  assert.equal(batteryCable({ ...o, chargeKw: 0.5 }).designA, batteryCable(o).designA);
});

test("OND file: the middle of the three efficiency voltages is the nominal DC voltage", () => {
  const ond = ["PVObject_=pvGInverter", "Manufacturer=Sample", "Model=10K", "PNomConv=10.0", "VNomEff=620.5,725.0,850.0"].join("\n");
  const p = parsePvsyst(ond, "a.OND");
  assert.equal((p.spec as Partial<InverterSpec>).nomDcV, 725);
});

test("an approved design keeps the ratings it was approved with; a newly approved one gets the current ones", () => {
  const { d } = strung(big, Array.from({ length: 10 }, () => [20]));
  const p = { latitude: 22.57, longitude: 88.36, northOffsetDeg: 0 };
  const row = (o: object, lockedAt: Date | null) => ({ engineering: { ...d, ...o } as never, energyEstimate: null, shadingSummary: null, detectedPanelCount: 200, lockedAt });
  const old = evaluateSaved(p, row({}, new Date()))!.result, now = evaluateSaved(p, row({ ratingRules: 2 }, new Date()))!.result, open = evaluateSaved(p, row({}, null))!.result;
  assert.match(old.protection.acMcb, /MCB 125 A/);
  assert.match(old.protection.dcIsolator, /1000 V DC/);
  assert.match(now.protection.acMcb, /MCCB 200 A/);
  assert.deepEqual(open.protection, now.protection);
});

test("package: the main cable of several inverters shows no voltage drop, because its length is not known", () => {
  const { d, r } = strung(inv("MIC 3000TL-X"), [[6], [6]], { acCable: "al" }, mod, 2);
  const rows = electricalOf({ eng: { design: d, result: r }, estimate: null, kwp: null, adjusted: null })!.cables;
  const main = rows.find((c) => c.label.startsWith("AC main cable"))!.value;
  assert.match(main, /A design current, voltage drop not worked out \(length not entered\)$/);
  assert.ok(!rows.some((c) => c.value.includes("0.00 %")), rows.map((c) => c.value).join(" | "));
  // cables with a length keep theirs
  assert.match(rows.find((c) => c.label.startsWith("AC cable"))!.value, new RegExp(`${r.cables[1].dropPct.toFixed(2)} % voltage drop at full sun$`));
});

test("main cable of several cables in parallel: one earth wire with each, together at least half the phase", () => {
  for (const [count, runs] of [[2, 2], [3, 3], [5, 4]]) {
    const { d, r } = strung(big, Array.from({ length: 10 * count }, () => [18]), { acCable: "al" }, mod, count);
    const main = r.cables.find((c) => c.label.startsWith("AC main cable"))!, earth = r.cables[3];
    assert.match(main.spec, new RegExp(`^${runs} in parallel`));
    assert.match(earth.spec, new RegExp(`^${runs} × ${earth.mm2} mm² Cu`));
    assert.ok(runs * earth.mm2 >= (runs * main.mm2 * 0.61) / 2, `${runs} × ${earth.mm2} mm² for ${runs} × ${main.mm2} mm² Al`);
    const note = r.checks.find((c) => c.title === "AC earth conductor")!.detail;
    assert.ok(note.includes(`${runs} × ${main.mm2} mm² Al`) && note.includes(`Use ${runs} × ${earth.mm2} mm² Cu`) && !note.includes("GI strip"), note);
    assert.ok(texts(d, r).includes(`3 pits · 4 / ${runs} × ${earth.mm2} mm² Cu`));
    assert.ok(buildSld(d, r).items.some((x) => x.type === "wire" && x.label === `AC earth bus · ${runs} × ${earth.mm2} mm² Cu`));
    assert.ok(r.earthing[1].conductor.startsWith(`${runs} × ${earth.mm2} mm² Cu`) && r.bom.find((b) => b.item === "Earthing")!.spec.includes(`4 / ${runs} × ${earth.mm2} mm² Cu`));
  }
  // GI strip chosen: warned where one strip is not enough, as before on a home
  const gi = { acCable: "al" as const, earthing: { pits: 3, laType: "conventional" as const, material: "gi" as const } };
  const warned = (r: ReturnType<typeof evaluate>) => r.checks.some((c) => c.level === "warn" && c.title === "AC earth conductor");
  assert.ok(warned(strung(big, Array.from({ length: 10 }, () => [18]), gi).r));
  assert.ok(!warned(strung(inv("MIC 3000TL-X"), [[6]], gi).r));
});

test("main cable: parallel cables are added until they carry the breaker, also for the largest entry", () => {
  const c = cableByCurrent(AC_CABLE_FLEX_BIG, 10000); // 20 inverters of 400 A × 1.25
  assert.ok(c.amp >= 10000, `${c.runs} × ${c.mm2} mm² carries ${c.amp} A`);
});

test("backup (EPS) side: breaker, residual protection, changeover and cable carry a large backup output, or an error says so", () => {
  const h = defaultHybridInverters().find((i) => i.phase === 3)!, bat = defaultBatteries().find((b) => b.bus === "HV")!;
  const run = (kw: number, o: { old?: boolean; runM?: number } = {}) => {
    const spec: InverterSpec = { ...h, acKw: kw, maxAcA: kw * 1.52, mpptCount: 4, backup: { ...h.backup!, kw } };
    const d = suggestDesign(south(40), mod, spec, 1, undefined, { systemType: "HYBRID", battery: bat });
    if (o.runM) d.backup = { ...d.backup!, epsRunM: o.runM };
    const r = evaluate(d, { ...ctx(40), oldRatings: o.old });
    return { d, r, cable: r.cables.find((c) => c.label.startsWith("Backup"))!, bad: r.checks.filter((c) => c.level === "fail" && c.title === "Battery: backup cable too thin") };
  };
  const p80 = run(80), need = (1.25 * 80000) / 690; // 145 A
  for (const t of [p80.r.protection.backupMcb!, p80.r.protection.changeover!]) assert.ok(amps(t) >= need, t);
  assert.match(p80.r.protection.backupMcb!, /MCCB 160 A/);
  assert.match(p80.r.protection.backupRccb!, /on each outgoing circuit/);
  assert.equal(p80.cable.mm2, 95); // 185 A
  assert.equal(p80.bad.length, 0);
  assert.ok(texts(p80.d, p80.r).some((t) => t.startsWith("MCCB 160 A · RCCB 30 mA")));
  assert.ok(buildSld(p80.d, p80.r).items.some((x) => x.type === "sym" && x.dev === "MCCB" && x.label === "160 A"));
  assert.match(p80.r.bom.find((b) => b.item === "Backup (EPS) DB")!.spec, /^MCCB 160 A/);
  // 125 kW: 226 A, more than one flexible cable carries
  assert.equal(run(125).bad.length, 1);
  assert.match(run(125).r.protection.backupMcb!, /MCCB 250 A/);
  // 65 kW: a 125 A breaker is not left behind a 100 A RCCB
  assert.match(epsSide({ ...h, backup: { ...h.backup!, kw: 65 } }, { units: 1, runM: 5, grid: true })!.rccb, /RCCB 125 A/);
  assert.ok(run(20, { runM: 300 }).r.checks.some((c) => c.level === "warn" && c.title === "Battery: backup cable voltage drop"));
  // the library sizes are as before; so is a design approved earlier
  for (const kw of [5, 10, 20, 40]) assert.deepEqual([run(kw).r.protection, run(kw).r.cables], [run(kw, { old: true }).r.protection, run(kw, { old: true }).r.cables]);
  assert.match(run(80, { old: true }).r.protection.backupMcb!, /MCB 125 A/);
});

test("two inverters: the pages and the drawing name the same MPPT count, and the drawing's table how many inverters", () => {
  const { d, r } = strung(inv("MIC 3000TL-X"), [[6], [6]], {}, mod, 2), used = r.mppts.filter((m) => m.strings);
  assert.equal(stringsOnMppts(d, used, "×"), "1×6 + 1×6 on 2 MPPTs");
  assert.ok(texts(d, r).includes("1×6 + 1×6 on 2 MPPT"));
  assert.ok(texts(d, r).some((t) => /^2 × .* 3 kW 1-ph$/.test(t)), texts(d, r).filter((t) => /kW/.test(t)).join(" | "));
});

test("home page sum: the columns it loads keep an earlier approved design on its approved cable", () => {
  const { d } = strung(big, Array.from({ length: 10 }, () => [18]), { acCable: "al" });
  const row = { engineering: d as never, energyEstimate: null, shadingSummary: null, detectedPanelCount: 180, layout: null, lockedAt: new Date() };
  const loaded = Object.fromEntries(Object.entries(row).filter(([k]) => k in ESTIMATE_COLUMNS)) as typeof row;
  const p = { latitude: 22.57, longitude: 88.36, northOffsetDeg: 0 };
  assert.deepEqual(evaluateSaved(p, loaded)!.result.cables, evaluateSaved(p, row)!.result.cables);
  assert.equal(evaluateSaved(p, loaded)!.result.cables[1].mm2, 70);
});
