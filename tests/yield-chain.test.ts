// Design side of the PVsyst-style chain: the electrical design applied to a stored estimate (calc.ts evaluate /
// adjustedYield, sim.ts designYield) and the one figure every surface shows (yield.ts finalEstimate).
import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { adjustedYield, evaluate, orientationGroups, suggestDesign, usableEstimate } from "@/lib/engineering/calc";
import { estimateEnergy, estimateEnergyRev3, readEstimate, REFERENCE, type EnergyEstimate } from "@/lib/energy/model";
import { chainFactor, euroEff, GENERIC_INV_CURVE, LOSS_ORDER, p90Factor } from "@/lib/energy/losschain";
import { inverterCurve } from "@/lib/engineering/inverter-data";
import { finalEstimate } from "@/lib/engineering/yield";
import type { EngineeringDesign, InverterSpec, ModuleSpec } from "@/lib/engineering/types";

const D2R = Math.PI / 180;
// model frame: x = east, y = up, z = south
const facing = (az: number, tilt: number): [number, number, number] => [Math.sin(az * D2R) * Math.sin(tilt * D2R), Math.cos(tilt * D2R), -Math.cos(az * D2R) * Math.sin(tilt * D2R)];
const KOL = { lat: 22.57, lng: 88.36, northOffsetDeg: 0 };
const perc = defaultModules().find((m) => m.make === "Waaree" && m.wp === 550)!;
const topcon = defaultModules().find((m) => /TOPCon/.test(m.tech))!;
const dual = defaultInverters().find((i) => i.model === "MIN 5000TL-X")!;

const N = 10;
const south = Array.from({ length: N }, () => facing(180, 15));
const estimate = (normals = south, uc = 25) =>
  estimateEnergy({ ...KOL, panels: normals.map((normal) => ({ normal, uc })), shadeAt: () => normals.map(() => 0) });
const E = estimate();
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

/** A module and inverter equal to the estimate's own assumptions: −0.37 %/°C, η 21 %, Fresnel AR, typical low light, PERC LID 2 %, generic inverter at DC/AC 1.1. */
function baseLikeDesign(): { d: EngineeringDesign; m: ModuleSpec; inv: InverterSpec } {
  const m: ModuleSpec = { ...perc, tkPmax: -0.37, lengthMm: 2310, widthMm: 1134, lowLight: undefined, iam: undefined, lidPct: undefined, tolUpPct: undefined };
  const inv: InverterSpec = { ...dual, acKw: 5, effCurve: GENERIC_INV_CURVE, euroEffPct: undefined, thresholdW: undefined, nightLossW: undefined };
  const { groups } = orientationGroups(south, 0);
  const d = suggestDesign(groups, m, inv);
  const nSer = Math.max(...d.mppts.flatMap((mp) => mp.strings.map((s) => s.segments.reduce((a, x) => a + x.count, 0))));
  // DC cable with exactly the estimate's 1.5 % at STC; AC cable with its 1 % at rated output
  d.dcMm2 = 4; d.dcRunM = (1.5 * 4 * nSer * m.vmp) / (200 * m.imp * 0.0225);
  d.acCable = "cu"; d.acMm2 = 10; d.acRunM = (1 * 10 * 230) / (200 * (5000 / 230) * 0.0225);
  return { d, m, inv };
}
const ctx = (energy: EnergyEstimate | null, n = N) => ({ ...KOL, energy, panelsAvailable: n });

test("a design equal to the estimate's assumptions gives the estimate back (±1 %), one chain with every step once", () => {
  const { d, inv } = baseLikeDesign();
  const r = evaluate(d, ctx(E));
  const y = adjustedYield(E, r, inv)!;
  assert.equal(r.dcKwp, 5.5);
  assert.ok(near(y.adjusted / y.base, 1, 0.01), `design ${y.adjusted.toFixed(0)} vs estimate ${y.base.toFixed(0)}`);
  // thermal: the same function on the same sky, so equal assumptions give the same loss
  assert.ok(near(r.thermal.annualLossPct, r.thermal.modelLossPct, 0.05), `${r.thermal.annualLossPct} vs ${r.thermal.modelLossPct}`);
  const keys = r.chain!.map((s) => s.key);
  assert.deepEqual(keys, [...LOSS_ORDER], "every PVsyst step once, in diagram order");
  assert.equal(new Set(keys).size, keys.length, "no key twice");
  assert.deepEqual(y.chain.map((s) => s.key), keys, "adjustedYield returns the same chain");
  // the chain multiplies out to the design's E_Grid, and the units a year are E_Grid × kWp
  const gi = y.chain.find((s) => s.key === "globInc")!;
  const product = y.chain.slice(keys.indexOf("globInc") + 1).reduce((v, s) => v * chainFactor(s), gi.value);
  const eGrid = y.chain.find((s) => s.key === "eGrid")!.value;
  assert.ok(near(product / eGrid, 1, 0.005), `product ${product} vs E_Grid ${eGrid}`);
  assert.ok(near(y.adjusted / (eGrid * r.dcKwp), 1, 0.001));
  // steps the design does not change keep the estimate's figure
  for (const k of ["iam", "soiling", "irrLevel", "temperature", "lid", "mismatch", "dcOhmic", "invEff", "unavailability"] as const) {
    const a = y.chain.find((s) => s.key === k)!.pct, b = E.lossChain!.find((s) => s.key === k)!.pct;
    assert.ok(near(a, b, 0.1), `${k}: design ${a} vs estimate ${b}`);
  }
  // the loss list is built from the same chain (shape kept for the reports)
  for (const l of r.losses) assert.ok(typeof l.label === "string" && Number.isFinite(l.pct) && typeof l.note === "string");
  assert.equal(r.losses.find((l) => l.label === "Panel temperature")!.pct, y.chain.find((s) => s.key === "temperature")!.pct);
  console.log("base-like design", Math.round(y.base), "→", Math.round(y.adjusted), "kWh/yr; P50", y.perKwp.toFixed(1), "kWh/kWp, PR", y.pr);
});

test("adjustedYield stays backward compatible and adds P50 / P90 / months / kWp", () => {
  const r = evaluate(suggestDesign(orientationGroups(south, 0).groups, perc, dual), ctx(E));
  const y = adjustedYield(E, r, dual)!;
  assert.equal(y.base, E.annual.clean * r.dcKwp);
  assert.equal(y.p50, y.adjusted);
  assert.ok(near(y.p90 / y.p50, p90Factor(E.assumptions.uncertainty), 1e-9));
  assert.equal(y.kwp, r.dcKwp);
  assert.equal(y.months.length, 12);
  assert.ok(near(y.months.reduce((s, m) => s + m.kwh, 0) / y.adjusted, 1, 0.002), "months add up to the year");
  assert.ok(y.adjusted > 6500 && y.adjusted < 8000, `5.5 kWp PERC + Growatt 5 kW: ${y.adjusted}`);
  assert.equal(adjustedYield(null, r, dual), null);
  console.log("default PERC + Growatt 5 kW: P50", Math.round(y.p50), "P90", Math.round(y.p90), "per kWp", y.perKwp.toFixed(1), "PR", y.pr);
});

test("one orientation: no string / orientation mismatch, and none of the old +1 % credit", () => {
  const r = evaluate(suggestDesign(orientationGroups(south, 0).groups, perc, dual), ctx(E));
  const ms = r.chain!.find((s) => s.key === "mismatchStrings")!;
  assert.equal(ms.pct, 0);
  assert.equal(r.chain!.find((s) => s.key === "mismatch")!.pct, 2, "module mismatch stays the estimate's 2 %");
  // east-west in one series string: the mismatch is applied in full
  const ew = [...Array(5)].map(() => facing(90, 10)).concat([...Array(5)].map(() => facing(270, 10)));
  const eEw = estimate(ew);
  const single = defaultInverters().find((i) => i.model === "MIC 3000TL-X")!;
  const rs = evaluate(suggestDesign(orientationGroups(ew, 0).groups, perc, single), ctx(eEw));
  const msEw = rs.chain!.find((s) => s.key === "mismatchStrings")!;
  assert.ok(msEw.pct > 3 && near(msEw.pct, rs.mismatchPct, 0.01), `east-west series mismatch ${msEw.pct} vs ${rs.mismatchPct}`);
});

test("inverter stage on the day mixture: clipping at DC/AC 1.5, none at 1.1", () => {
  const { d, inv } = baseLikeDesign();
  const at = (acKw: number) => evaluate({ ...d, inverter: { ...inv, acKw, maxDcKw: 10 } }, ctx(E));
  const r11 = at(5), r15 = at(5.5 / 1.5);
  const clip = (r: ReturnType<typeof at>) => r.chain!.find((s) => s.key === "invClip")!.pct;
  assert.ok(clip(r11) < 0.2, `DC/AC 1.1: ${clip(r11)} %`);
  assert.ok(clip(r15) > 0.3, `DC/AC 1.5: ${clip(r15)} %`);
  assert.equal(r15.clippingPct, clip(r15), "clippingPct is the chain's");
  assert.ok(adjustedYield(E, r15, r15.mppts.length ? d.inverter : inv)!.adjusted < adjustedYield(E, r11, inv)!.adjusted);
  console.log("clipping DC/AC 1.1:", clip(r11), "%, 1.5:", clip(r15), "%");
});

test("DC wiring: the year's loss is about half the STC drop (I² law); AC wiring at nominal current replaces the estimate's", () => {
  const { d } = baseLikeDesign();
  for (const run of [20, 40]) {
    const r = evaluate({ ...d, dcRunM: run }, ctx(E));
    const stc = r.cables[0].dropPct;
    const year = r.chain!.find((s) => s.key === "dcOhmic")!.pct;
    assert.ok(year / stc > 0.35 && year / stc < 0.65, `${run} m: ${year} % a year vs ${stc} % at STC`);
  }
  const r = evaluate({ ...d, acRunM: 30 }, ctx(E));
  const ac = r.chain!.find((s) => s.key === "acOhmic")!.pct;
  assert.ok(ac > 0 && ac < r.cables[1].dropPct, `AC ${ac} % a year vs ${r.cables[1].dropPct} % at the max current`);
  assert.equal(r.chain!.filter((s) => s.key === "acOhmic").length, 1, "AC wiring once (the estimate's is replaced)");
});

test("night consumption and power threshold only with OND data", () => {
  const { d, inv } = baseLikeDesign();
  const r0 = evaluate(d, ctx(E));
  const pct = (r: typeof r0, k: string) => r.chain!.find((s) => s.key === k)!.pct;
  assert.equal(pct(r0, "invNight"), 0);
  assert.equal(pct(r0, "invThreshold"), 0);
  const r1 = evaluate({ ...d, inverter: { ...inv, nightLossW: 5, thresholdW: 60 } }, ctx(E));
  assert.ok(pct(r1, "invNight") > 0.05 && pct(r1, "invNight") < 0.5, `night ${pct(r1, "invNight")}`);
  assert.ok(pct(r1, "invThreshold") >= 0, "threshold never a gain");
  const r2 = evaluate({ ...d, inverter: { ...inv, thresholdW: 600 } }, ctx(E));
  assert.ok(pct(r2, "invThreshold") > pct(r1, "invThreshold"), "a higher threshold loses more");
  assert.ok(r1.losses.some((l) => /night/i.test(l.label)), "listed when it applies");
  assert.ok(!r0.losses.some((l) => /night/i.test(l.label)), "not listed without data");
});

test("inverter curve: OND curve, else generic scaled to the European, else to the max efficiency", () => {
  const ond: [number, number][] = [[10, 95], [20, 97], [50, 97.8], [100, 97.5]];
  assert.equal(inverterCurve({ effPct: 98, effCurve: ond }).from, "ond");
  const eu = inverterCurve({ effPct: 98, euroEffPct: 97.0 });
  assert.equal(eu.from, "euro");
  assert.ok(near(euroEff(eu.curve), 97.0, 0.01));
  const mx = inverterCurve({ effPct: 97.0 });
  assert.equal(mx.from, "max");
  assert.ok(near(Math.max(...mx.curve.map((p) => p[1])), 97.0, 0.01));
  // a better inverter loses less in conversion
  const { d, inv } = baseLikeDesign();
  const good = evaluate({ ...d, inverter: { ...inv, effCurve: undefined, euroEffPct: 98.2 } }, ctx(E));
  const base = evaluate(d, ctx(E));
  const ie = (r: typeof base) => r.chain!.find((s) => s.key === "invEff")!.pct;
  assert.ok(ie(good) < ie(base) - 0.5, `${ie(good)} vs ${ie(base)}`);
});

test("module and mounting: TOPCon gains on LID and heat; flush runs hotter; NOCT only for comparison", () => {
  const { groups } = orientationGroups(south, 0);
  const rP = evaluate(suggestDesign(groups, perc, dual), ctx(E));
  const rT = evaluate(suggestDesign(groups, topcon, dual), ctx(E));
  const rF = evaluate({ ...suggestDesign(groups, perc, dual), mounting: "flush" }, ctx(E));
  const lid = (r: typeof rP) => r.chain!.find((s) => s.key === "lid")!.pct;
  assert.equal(lid(rP), 2);
  assert.equal(lid(rT), 0.5, "n-type: no B-O LID");
  assert.ok(rT.thermal.annualLossPct < rP.thermal.annualLossPct);
  assert.ok(rF.thermal.annualLossPct > rP.thermal.annualLossPct, "flush (Uc 20) hotter than unknown height (Uc 25)");
  assert.deepEqual(Object.values(rF.thermal.uc!), [20]);
  assert.deepEqual(Object.values(rP.thermal.uc!), [25]);
  assert.ok(rP.thermal.noctLossPct! > 3 && rP.thermal.noctLossPct! < 15, "NOCT figure kept for comparison");
  const yP = adjustedYield(E, rP, dual)!, yF = adjustedYield(E, rF, dual)!;
  assert.ok(yF.adjusted < yP.adjusted, "flush mounting gives less");
  // a raised structure measured in the model (≥ 1 m) gets Uc 29 on both sides
  const hs = south.map(() => 1.8);
  const og = orientationGroups(south, 0, hs);
  const eRaised = estimate(south, 29);
  const rR = evaluate(suggestDesign(og.groups, perc, dual), ctx(eRaised));
  assert.deepEqual([Object.values(rR.thermal.uc!), Object.values(rR.thermal.ucModel!)], [[29], [29]]);
});

test("old estimates: a rev-3 figure is converted and gets a design chain; an estimate without a chain still gives a figure", () => {
  const e3 = estimateEnergyRev3({ ...KOL, panels: south.map((normal) => ({ normal })), shadeAt: () => south.map(() => 0) });
  const conv = readEstimate(JSON.parse(JSON.stringify(e3)))!;
  assert.equal(conv.migratedFrom, 3);
  const r = evaluate(suggestDesign(orientationGroups(south, 0).groups, perc, dual), ctx(conv));
  assert.ok(r.chain?.length, "chain from a converted estimate");
  assert.deepEqual(Object.values(r.thermal.ucModel!), [REFERENCE.uc], "converted figures were made for a raised reference");
  // raw rev-3 JSON also works (converted on the way in)
  assert.ok(usableEstimate(e3)?.lossChain?.length);
  // a bare estimate (no profiles, no chain): energy-based shading, figure kept
  const bare = { annual: { clean: 1400, dirty: 1300, noShade: 1420 }, months: [...Array(12)].map((_, i) => ({ month: i + 1, clean: 117, dirty: 110, noShade: 118, poa: 150, days: 30 })), assumptions: {}, performanceRatio: 0.78, method: "m" } as unknown as EnergyEstimate;
  const rb = evaluate(suggestDesign(orientationGroups(south, 0).groups, perc, dual), { ...ctx(bare), shadingPct: 7 });
  assert.equal(rb.chain, undefined);
  const sh = rb.losses.find((l) => l.label === "Shading (year average)")!;
  assert.ok(near(sh.pct, (1 - 1400 / 1420) * 100, 1e-9), `energy-based shading ${sh.pct}, not the 7 % of the shaded area`);
  const yb = adjustedYield(bare, rb, dual)!;
  assert.ok(yb.adjusted > 0 && yb.chain.length === 0);
});

test("finalEstimate: one figure — the design's P50 for the kWp in strings, else the estimate for the system size", () => {
  const { groups } = orientationGroups(south, 0);
  const d = suggestDesign(groups, perc, dual);
  const project = { ...KOL, latitude: KOL.lat, longitude: KOL.lng, systemSizeKw: 6, finance: { degradationPct: 0.7 } };
  const version = { engineering: d as never, energyEstimate: JSON.parse(JSON.stringify(E)), shadingSummary: null, detectedPanelCount: N };
  const f = finalEstimate(project, version);
  assert.equal(f.source, "design");
  assert.equal(f.kwp, 5.5, "kWp of the panels in strings, not the project's 6 kW");
  const y = f.yield!;
  assert.ok(near(f.estimate!.annual.clean * f.kwp!, y.adjusted, 2), `${f.estimate!.annual.clean} × ${f.kwp} vs ${y.adjusted}`);
  assert.equal(f.annualKwh, Math.round(f.estimate!.annual.clean * 5.5));
  assert.ok(f.p90Kwh! < f.annualKwh!);
  assert.deepEqual(f.estimate!.lossChain, y.chain, "the design chain");
  assert.ok(near(f.estimate!.pxx!.p50, f.estimate!.annual.clean, 0.05), "P50 row = the yearly figure (shown to 0.1)");
  assert.equal(f.estimate!.aging!.length, 25);
  assert.ok(near(f.estimate!.aging![24].factor, Math.pow(1 - 0.007, 24), 1e-4), "degradation from the finance inputs");
  assert.ok(near(f.estimate!.months.reduce((s, m) => s + m.clean, 0), f.estimate!.annual.clean, 0.5));
  // the final estimate is never adjusted twice
  assert.ok(near(adjustedYield(f.estimate, f.engineering!.result)!.adjusted, f.estimate!.annual.clean * 5.5, 1e-6));
  // without a design: the estimate for the system size
  const b = finalEstimate(project, { ...version, engineering: null });
  assert.equal(b.source, "base");
  assert.equal(b.kwp, 6);
  assert.equal(b.estimate!.annual.clean, E.annual.clean);
  assert.equal(b.annualKwh, Math.round(E.annual.clean * 6));
  // no estimate at all
  assert.equal(finalEstimate(project, { ...version, energyEstimate: null }).estimate, null);
  console.log("finalEstimate:", f.annualKwh, "kWh P50,", f.p90Kwh, "P90 for", f.kwp, "kWp; base", b.annualKwh, "for", b.kwp, "kWp");
});

test("heat: the design's yearly figure is the chain's temperature step, and the months keep their shape around it", () => {
  const r = evaluate(suggestDesign(orientationGroups(south, 0).groups, perc, dual), ctx(E));
  const step = r.chain!.find((s) => s.key === "temperature")!.pct;
  assert.equal(r.thermal.annualLossPct, step);
  const m = r.thermal.months.map((x) => x.lossPct);
  assert.ok(Math.min(...m) < step && Math.max(...m) > step, `${step} within ${m.join(" ")}`);
  assert.equal(r.losses.find((l) => /temperature/i.test(l.label))!.pct, step);
  assert.ok(r.checks.find((c) => c.title === "Panel temperature")!.detail.includes(`temperature loss is ${step.toFixed(1)} %`));
});
