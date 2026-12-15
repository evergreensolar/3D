// .OND / .PAN reading: phase from the AC current, the extra inverter data, measured module points, and the
// checks that use them (cases from real Deye SUN-5K-G03 / G04 files and a TÜV-tested 620 Wp TOPCon PAN).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePvsyst } from "@/lib/engineering/pvsyst";
import { dcIssue, derateText, pvIssue, euroFromCurve, phaseFromCurrent, phaseIssue, yearEff, acVolts } from "@/lib/engineering/inverter-data";
import { evaluate, orientationGroups, rankInverters, suggestDesign } from "@/lib/engineering/calc";
import { inverterSpecSchema, moduleSpecSchema } from "@/lib/engineering/schema";
import { datasheetChanges, datasheetCheck, datasheetFor, withDatasheet } from "@/lib/engineering/datasheets";
import type { InverterSpec, ModuleSpec } from "@/lib/engineering/types";

const ond = (o: { model: string; vMin: number; vMax: number; vAbs: number; iNom: number; iMax: number; iDc: number; pts: string }) => `PVObject_=pvGInverter
  PVObject_Commercial=pvCommercial
    Manufacturer=Deye
    Model=${o.model}
    DataSource=Deye
    Width=0.330
    Height=0.323
    Depth=0.190
    Weight=7.500
  End of PVObject pvCommercial
  Transfo=Without
  Converter=TConverter
    PNomConv=5.000
    PMaxOUT=5.500
    VOutConv=400.0
    VMppMin=${o.vMin}
    VMPPMax=${o.vMax}
    VAbsMax=${o.vAbs}
    PSeuil=24.8
    EfficMax=97.50
    EfficEuro=97.30
    MonoTri=Tri
    PNomDC=5.000
    PMaxDC=6.500
    IMaxDC=${o.iDc}
    INomAC=${o.iNom}
    IMaxAC=${o.iMax}
    TPNom=45.0
    TPMax=25.0
    TPLim1=47.0
    TPLimAbs=65.0
    PLim1=4.800
    ProfilPIO=TCubicProfile
      ${o.pts}
      Point_9=0,0
    End of TCubicProfile
  End of TConverter
  NbInputs=2
  NbMPPT=2
  TanPhiMin=-0.750
  TanPhiMax=0.750
  Night_Loss=1.00
End of PVObject pvGInverter
`;
const PTS4 = "Point_1=25,0\n      Point_2=150,140\n      Point_3=250,238\n      Point_4=500,483\n      Point_5=1000,972\n      Point_6=1500,1461\n      Point_7=3000,2925\n      Point_8=5000,4868";
const PTS3 = "Point_1=25,0\n      Point_2=150,120\n      Point_3=250,220\n      Point_4=500,471\n      Point_5=1000,972\n      Point_6=1500,1470\n      Point_7=3000,2949\n      Point_8=5000,4888";
// G04: the file says "Tri" and 400 V, but 21.7 A at 5 kW is single phase (5000 / 230)
const G04 = ond({ model: "SUN-5K-G04", vMin: 70, vMax: 500, vAbs: 550, iNom: 21.7, iMax: 23.9, iDc: 19.5, pts: PTS4 });
// G03: truly three phase (5000 / (√3 × 400) = 7.2 A)
const G03 = ond({ model: "SUN-5K-G03", vMin: 120, vMax: 1000, vAbs: 1100, iNom: 7.2, iMax: 8, iDc: 40, pts: PTS3 });

test("phase from AC current", () => {
  assert.equal(phaseFromCurrent(5, 21.7), 1);
  assert.equal(phaseFromCurrent(5, 7.2), 3);
  assert.equal(phaseFromCurrent(10, 16.7), 3);
  assert.equal(phaseFromCurrent(5, 3), undefined); // fits neither
});

test("an OND file that says three phase for a single-phase inverter is corrected from its current", () => {
  const p = parsePvsyst(G04, "SUN-5K-G04.OND");
  assert.equal(p.kind, "inverter");
  const s = p.spec as InverterSpec;
  assert.equal(s.phase, 1);
  assert.equal(s.acV, 230);
  assert.equal(p.warnings.length, 2);
  assert.match(p.warnings[0], /says three phase.*21\.7 A.*single-phase 230 V/);
  // IMaxDC=19.5 for 2 MPPTs is Deye's per-MPPT Isc limit (datasheet: 13 A input, 19.5 A Isc per MPPT), not 9.8 A each
  assert.equal(s.maxIscA, 19.5);
  assert.equal(s.maxInputA, 13);
  assert.equal(s.dcPerMppt, true);
  assert.match(p.warnings[1], /short-circuit limit per MPPT/);
  assert.ok(!p.guessed.some((g) => /all inputs ÷/.test(g)));
  assert.match(s.phaseNote!, /Taken as single phase/);
  assert.ok(inverterSpecSchema.safeParse(s).success, "valid spec");
  assert.ok(inverterSpecSchema.parse(s).phaseNote, "the schema keeps the new fields");
});

test("a true three-phase OND stays three phase, with all the extra data read", () => {
  const p = parsePvsyst(G03, "SUN-5K-G03.OND");
  const s = p.spec as InverterSpec;
  assert.equal(s.phase, 3);
  assert.equal(s.acV, 400);
  assert.equal(p.warnings.length, 0);
  assert.equal(s.nomAcA, 7.2);
  assert.equal(s.maxAcA, 8);
  assert.equal(s.maxAcKw, 5.5);
  assert.equal(s.euroEffPct, 97.3);
  assert.equal(s.thresholdW, 24.8);
  assert.deepEqual(s.derate, { fullC: 25, nomC: 45, limC: 47, limKw: 4.8, offC: 65 });
  assert.equal(s.pfMin, 0.8);
  assert.equal(s.nightLossW, 1);
  assert.equal(s.widthMm, 330);
  assert.equal(s.weightKg, 7.5);
  assert.equal(s.transformer, "Transformerless");
  assert.equal(s.dcTotalA, 40);
  assert.equal(s.maxInputA, 20); // 40 A for both inputs ÷ 2 MPPT
  assert.ok(p.guessed.some((g) => /all inputs ÷ 2 MPPT/.test(g)), "says how the per-MPPT current was worked out");
  assert.equal(s.effCurve!.length, 7);
  const eu = euroFromCurve(s.effCurve!);
  assert.ok(eu > 96 && eu < 98.5, `euro from curve ${eu}`);
});

test("a saved inverter whose phase does not fit its current is flagged, and fails the design check", () => {
  const wrong = { ...(parsePvsyst(G04, "x.OND").spec as InverterSpec), phase: 3 as const, phaseNote: undefined, acV: undefined };
  const pi = phaseIssue(wrong);
  assert.equal(pi?.looks, 1);
  assert.equal(phaseIssue({ ...wrong, phase: 1 }), null);
  // hand-entered catalogue values (no rated current): judged from the max current
  assert.equal(phaseIssue({ phase: 1, acKw: 5, maxAcA: 22.7 }), null);
  assert.equal(phaseIssue({ phase: 3, acKw: 10, maxAcA: 16.7 }), null);
  assert.equal(phaseIssue({ phase: 3, acKw: 5, maxAcA: 22.7 })?.looks, 1);
  assert.equal(acVolts({ phase: 3, acV: 230 }), 415, "a single-phase voltage on a three-phase inverter is not used");
});

const D2R = Math.PI / 180;
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const PAN = `PVObject_=pvModule
  PVObject_Commercial=pvCommercial
    Manufacturer=WAAREE ENERGIES LIMITED
    Model=BiN-21-620
    DataSource=TUV Rheinland
    Width=1.134
    Height=2.382
    Remarks, Count=1
      Str_1=G12R TOPCON solar cell 16BB
    End of Remarks=x
  End of PVObject pvCommercial
  Technol=mtSiMono
  NCelS=66
  NCelP=2
  NDiode=3
  PNom=620.0
  PNomTolLow=0.00
  PNomTolUp=2.00
  BifacialityFactor=0.782
  Isc=16.020
  Voc=49.10
  Imp=15.000
  Vmp=41.33
  muISC=6.98
  muPmpReq=-0.296
  RShunt=350
  Rp_0=1400
  Rp_Exp=5.50
  RSerie=0.174
  Gamma=1.061
  muGamma=-0.0004
  VMaxIEC=1500
  IMaxDiode=30.0
  OperPoints, list of=3 tOperPoint
    Point_1=True,1000,25.0,0.00,48.87,15.718,14.897,41.28,614.95
    Point_2=True,200,25.0,-2.31,46.12,3.205,3.021,39.79,120.21
    Point_3=False,400,25.0,-0.35,0.00,0.000,0.000,0.00,245.24
  End of List OperPoints
End of PVObject pvModule
`;

test("PAN: TOPCon from the remarks, measured operating points, bypass diode current", () => {
  const p = parsePvsyst(PAN, "BiN-21-620.PAN");
  const m = p.spec as ModuleSpec;
  assert.equal(m.tech, "N-type TOPCon bifacial");
  assert.equal(m.measured?.length, 2, "only the measured (True) points");
  assert.deepEqual(m.measured![0], { g: 1000, t: 25, voc: 48.87, isc: 15.718, vmp: 41.28, imp: 14.897, pmp: 614.95 });
  assert.equal(m.diodeMaxA, 30);
  assert.ok(moduleSpecSchema.safeParse({ ...m, weightKg: 34, dcr: false }).success);
});

test("design checks: supply phase from the survey, sanctioned load, Euro efficiency, heat derating", () => {
  const mod = { ...(parsePvsyst(PAN, "m.PAN").spec as ModuleSpec), weightKg: 34, dcr: true };
  const g04 = parsePvsyst(G04, "a.OND").spec as InverterSpec;
  const g03 = parsePvsyst(G03, "b.OND").spec as InverterSpec;
  const { groups } = orientationGroups([...Array(8)].map(() => facing(180, 15)), 0);
  const ctx = { lat: 22.57, lng: 88.36, northOffsetDeg: 0, energy: null, panelsAvailable: 8 };

  // three-phase inverter on a single-phase supply: fail
  const r3 = evaluate(suggestDesign(groups, mod, g03), { ...ctx, supply: { phase: 1, sanctionedKw: 4 } });
  assert.ok(r3.checks.some((c) => c.level === "fail" && /Three-phase inverter on a single-phase supply/.test(c.title)));
  assert.ok(r3.checks.some((c) => c.level === "warn" && /Above the sanctioned load/.test(c.title)));
  // the single-phase one matches
  const r1 = evaluate(suggestDesign(groups, mod, g04), { ...ctx, supply: { phase: 1, sanctionedKw: 5 } });
  assert.ok(r1.checks.some((c) => c.level === "ok" && /Inverter matches the supply/.test(c.title)));
  assert.ok(!r1.checks.some((c) => /sanctioned/.test(c.title)));
  assert.ok(r1.checks.some((c) => /single phase, 230 V/.test(c.title)));
  assert.ok(r1.checks.some((c) => /heat derating/.test(c.title)));
  // the year's conversion loss uses the European efficiency, not the max
  const conv = r1.losses.find((l) => l.label === "Inverter conversion")!;
  assert.equal(+conv.pct.toFixed(2), +(100 - 97.3).toFixed(2));
  assert.equal(yearEff(g04).from, "euro");
  // AC voltage drop at 230 V for the single-phase inverter
  assert.match(r1.cables[1].spec, /2C/);
  // a wrongly saved phase fails the check and drops the inverter down the recommendations
  const wrong = { ...g04, phase: 3 as const, phaseNote: undefined };
  const rw = evaluate(suggestDesign(groups, mod, wrong), ctx);
  assert.ok(rw.checks.some((c) => c.level === "fail" && /phase looks wrong/.test(c.title)));
  const ranked = rankInverters([{ id: "w", spec: wrong }, { id: "ok", spec: g04 }], 4.96, 1);
  assert.equal(ranked[0].id, "ok");
});

test("620 W panels on the Deye G04: Isc fits 19.5 A per MPPT, a little clipping at 13 A", () => {
  const mod = { ...(parsePvsyst(PAN, "m.PAN").spec as ModuleSpec), weightKg: 34, dcr: true };
  const g04 = parsePvsyst(G04, "a.OND").spec as InverterSpec;
  const { groups } = orientationGroups([...Array(8)].map(() => facing(180, 15)), 0);
  const r = evaluate(suggestDesign(groups, mod, g04), { lat: 22.57, lng: 88.36, northOffsetDeg: 0, energy: null, panelsAvailable: 8 });
  assert.ok(!r.checks.some((c) => /short-circuit current too high/.test(c.title)), "Isc 16 A < 19.5 A");
  assert.ok(r.checks.some((c) => c.level === "warn" && /current limited/.test(c.title)), "Imp 15 A > 13 A usable");
});

test("an inverter saved with the file's per-MPPT current split over the MPPTs is flagged with a fix", () => {
  const old = { ...(parsePvsyst(G04, "a.OND").spec as InverterSpec), maxInputA: 9.8, maxIscA: 12.3, dcPerMppt: undefined, dcNote: undefined };
  const d = dcIssue(old);
  assert.deepEqual([d?.maxIscA, d?.maxInputA], [19.5, 13]);
  assert.equal(dcIssue({ ...old, maxInputA: 13, maxIscA: 19.5 }), null, "already fixed by hand");
  assert.equal(dcIssue({ ...old, dcPerMppt: true }), null);
  // a real total (G03: 40 A for 2 MPPTs = 20 A each) is left alone
  const g03 = parsePvsyst(G03, "b.OND").spec as InverterSpec;
  assert.equal(g03.dcPerMppt, undefined);
  assert.equal(dcIssue(g03), null);
});

// PVBLINK PVBSM3.3K-M1: single MPPT, PMaxDC = PNomDC = PNomConv (only the DC rating), no PLim1, no VStart
const PVB = `PVObject_=pvGInverter
  PVObject_Commercial=pvCommercial
    Manufacturer=PVBLINK
    Model=PVBSM3.3K-M1
    Weight=6.500
  End of PVObject pvCommercial
  Transfo=Without
  Converter=TConverter
    PNomConv=3.300
    PMaxOUT=3.300
    VOutConv=230.0
    VMppMin=80
    VMPPMax=580
    VAbsMax=600
    PSeuil=16.3
    EfficMax=98.60
    EfficEuro=98.10
    MonoTri=Mono
    PNomDC=3.300
    PMaxDC=3.300
    IDCMax=0.0
    IMaxDC=18.0
    INomAC=14.3
    IMaxAC=14.3
    TPNom=50.0
    TPMax=25.0
    TPLim1=60.0
  End of TConverter
  NbInputs=1
  NbMPPT=1
End of PVObject pvGInverter
`;

test("PMaxDC equal to the AC rating is not taken as the PV limit (an inverter with no datasheet values kept)", () => {
  const p = parsePvsyst(PVB.replace("PVBLINK", "OtherMake"), "x.OND");
  const s = p.spec as InverterSpec;
  assert.equal(s.phase, 1);
  assert.equal(s.acV, 230);
  assert.equal(s.maxDcKw, 4.62);
  assert.match(s.pvNote!, /only the inverter's DC input rating/);
  assert.equal(s.maxInputA, 18, "one MPPT: the file's 18 A is not divided");
  assert.equal(s.dcPerMppt, undefined);
  assert.equal(p.warnings.length, 1);
  assert.equal(derateText(s), "3.3 kW up to 50 °C", "no repeat of the same power at 25 °C, no limit without its power");
  assert.equal(pvIssue({ ...s, maxDcKw: 3.3, pvNote: undefined })?.maxDcKw, 4.62);
  assert.equal(pvIssue(s), null);
  // Deye writes the real max PV power there (6.5 kWp on 5 kW): kept
  assert.equal((parsePvsyst(G04, "a.OND").spec as InverterSpec).maxDcKw, 6.5);
});

test("PVBLINK PVBSM3.3K-M1: the file's values are kept, the datasheet fills its gaps", () => {
  const p = parsePvsyst(PVB, "PVBSM3.3K-M1_New.OND");
  const s = p.spec as InverterSpec;
  assert.equal(s.maxDcKw, 4.95, "datasheet: recommended max PV power 4.95 kW");
  assert.equal(s.maxIscA, 22);
  assert.equal(s.maxInputA, 18);
  assert.equal(s.startV, 40);
  assert.equal(s.pfMin, 0.8);
  assert.equal(s.effPct, 98.6, "the file's 98.6 % is kept (datasheet 98.5 %, within tolerance)");
  assert.equal(s.pvNote, undefined);
  assert.equal(p.warnings.length, 0);
  assert.ok(!p.guessed.some((g) => /Isc|Start voltage/.test(g)), "no guesses left that the datasheet settles");
  assert.match(s.datasheetNote!, /Max PV power: 4\.62 → 4\.95 kWp/);
  assert.ok(inverterSpecSchema.parse(s).datasheetNote);
  // an entry saved before (file values, 3.3 kWp) is offered the datasheet values
  const ds = datasheetFor("inverter", "PVBLINK", "PVBSM3.3K-M1")!;
  const saved = { ...s, maxDcKw: 3.3, maxIscA: 22.5, startV: 96, pfMin: undefined, datasheetNote: undefined };
  const ch = datasheetChanges("inverter", saved, ds);
  for (const x of ["Start voltage: 96 → 40 V", "Isc per MPPT: 22.5 → 22 A", "Max PV power: 3.3 → 4.95 kWp", "Power factor: — → 0.8"]) assert.ok(ch.includes(x), ch.join(" | "));
  assert.ok(!ch.some((x) => /efficiency/.test(x)), "the file's efficiency is not replaced");
  assert.ok(datasheetCheck("inverter", s, ds).every((r) => r.ok), JSON.stringify(datasheetCheck("inverter", s, ds).filter((r) => !r.ok)));
  assert.equal(datasheetChanges("inverter", withDatasheet("inverter", saved, ds), ds).length, 0);
  assert.equal(datasheetFor("inverter", "pvblink", "PVBSM4K-M1")?.values.maxDcKw, 6);
  assert.equal(datasheetFor("inverter", "Deye", "SUN-5K-G04"), null);
  // 6 × 620 W = 3.72 kWp on it passes; 9 × 620 W = 5.58 kWp is too much
  const mod = { ...(parsePvsyst(PAN, "m.PAN").spec as ModuleSpec), weightKg: 34, dcr: true };
  const run = (n: number) => evaluate(suggestDesign(orientationGroups([...Array(n)].map(() => facing(180, 15)), 0).groups, mod, s), { lat: 22.57, lng: 88.36, northOffsetDeg: 0, energy: null, panelsAvailable: n });
  assert.ok(!run(6).checks.some((c) => c.level === "fail"), JSON.stringify(run(6).checks.filter((c) => c.level === "fail")));
  assert.ok(run(9).checks.some((c) => c.level === "fail" && /Too much PV/.test(c.title)));
});

// Premier PE-132-620THGB-G12R PAN (URS test house): its STC figures differ from the datasheet's, it calls the cell "mono"
const PREMIER_PAN = `PVObject_=pvModule
  PVObject_Commercial=pvCommercial
    Manufacturer=Premier Energies Global Environment Pvt.
    Model=PE-132-620THGB-G12R
    DataSource=URS PRODUCTS AND TESTING PVT LTD.
    Width=1.134
    Height=2.382
    Depth=0.030
    Weight=34.000
  End of PVObject pvCommercial
  Technol=mtSiMono
  NCelS=66
  NCelP=2
  NDiode=3
  PNom=620.0
  PNomTolUp=2.00
  BifacialityFactor=0.800
  Isc=15.620
  Voc=49.50
  Imp=15.200
  Vmp=40.60
  muISC=6.08
  muVocSpec=-124.5
  muPmpReq=-0.282
  RShunt=1400
  RSerie=0.149
  Gamma=1.062
  VMaxIEC=1500
End of PVObject pvModule
`;

test("Premier PE-132-620 G12R: the PAN's values are kept, checked against the datasheet, gaps filled from it", () => {
  const p = parsePvsyst(PREMIER_PAN, "PE-132-620THGB-G12R.PAN");
  const m = p.spec as ModuleSpec;
  assert.deepEqual([m.voc, m.isc, m.vmp, m.imp], [49.5, 15.62, 40.6, 15.2], "the file's STC values");
  assert.deepEqual([m.tkVoc, m.tkPmax, m.tkIsc], [-0.252, -0.282, 0.039], "the file's coefficients");
  assert.deepEqual([m.weightKg, m.depthMm, m.tolUpPct], [34, 30, 2], "the file's size and tolerance");
  // only what a PAN never holds (or only says vaguely) comes from the datasheet
  assert.deepEqual([m.noct, m.maxSeriesFuseA, m.tech], [45, 30, "N-type TOPCon bifacial"]);
  assert.deepEqual([m.degr1Pct, m.degrYrPct, m.warrantyYears, m.productWarrantyYears, m.windPa, m.snowPa], [1, 0.4, 30, 12, 2400, 5400]);
  assert.ok(!p.guessed.some((g) => /fuse|NOCT/i.test(g)), p.guessed.join(" | "));
  // the check: Voc +1.1 %, Isc −3.0 % are within the datasheet's ±3 %; tolerance and frame depth differ
  const ds = datasheetFor("module", m.make, m.model)!;
  const c = datasheetCheck("module", m, ds);
  assert.deepEqual(c.filter((r) => !r.ok).map((r) => r.label), ["Tolerance +", "Frame depth"]);
  assert.equal(c.find((r) => r.label === "Voc")?.diff, "+1.1 %");
  assert.equal(c.find((r) => r.label === "Isc")?.diff, "-3.0 %");
  assert.ok(c.find((r) => r.label === "Isc")?.ok);
  assert.match(m.datasheetNote!, /match \(differ: Tolerance \+ 2 vs 3, Frame depth 30 vs 35\)/);
  assert.ok(moduleSpecSchema.safeParse(m).success, JSON.stringify(moduleSpecSchema.safeParse(m).error?.issues));
  // a saved entry (before this) gets only the gaps filled, never its file values replaced
  const saved = { ...m, noct: undefined, degr1Pct: undefined, tech: "Mono bifacial", fromFile: undefined, datasheetNote: undefined };
  const ch = datasheetChanges("module", saved, ds);
  assert.ok(ch.includes("NOCT: — → 45 °C") && ch.includes("Cell: Mono bifacial → N-type TOPCon bifacial"), ch.join(" | "));
  assert.ok(!ch.some((x) => /^(Voc|Isc|Weight|Frame depth|Tolerance)/.test(x)), ch.join(" | "));
  const after = withDatasheet("module", saved, ds);
  assert.deepEqual([after.voc, after.isc, after.weightKg], [49.5, 15.62, 34]);
  assert.equal(datasheetChanges("module", after, ds).length, 0);
  assert.equal(datasheetFor("module", "Premier Energies", "PE-132-600THGB-G12R")?.values.voc, 48.18);
  assert.equal(datasheetFor("module", "Premier Energies", "TOPCon 620 Wp (DCR)"), null, "typical catalogue entries are not touched");
  assert.equal(datasheetFor("module", "WAAREE ENERGIES LIMITED", "BiN-21-620"), null);
});
