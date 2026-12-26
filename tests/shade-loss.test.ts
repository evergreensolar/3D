// The electrical effect of shade on strings (lib/energy/shadeloss.ts) from the 3D model to the figures on the pages.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { detectPanels } from "@/lib/scene/panels";
import { ShadingEngine } from "@/lib/scene/shading";
import { SectionShader } from "@/lib/scene/sections";
import { sunState, SIM_YEAR } from "@/lib/scene/sun";
import { istDate } from "@/lib/time";
import { instantOutputKw, readEstimate, type EnergyEstimate } from "@/lib/energy/model";
import { momentFactor, seriesTotal, seriesYear, withSeries, YearShade } from "@/lib/energy/shadeloss";
import { customerEstimate, shadeHints, shadeSentence, shadeView } from "@/lib/energy/shade-view";
import { correctedShade, needsReprocessing } from "@/lib/processing/shade-heal";
import { PIPELINE_VERSION } from "@/lib/processing/version";
import { designStringShade } from "@/lib/engineering/store";
import { finalEstimate, liveFactorOf } from "@/lib/engineering/yield";
import { orientationGroups, rankInverters, suggestDesign } from "@/lib/engineering/calc";
import { defaultInverters, defaultModules } from "@/lib/engineering/catalog";
import { processed, roof, SITE } from "./shade-models";

const loss = (e: EnergyEstimate) => (1 - e.annual.clean / e.annual.noShade) * 100;
const near = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);
const site = { latitude: SITE.lat, longitude: SITE.lng, northOffsetDeg: 0, systemSizeKw: 3.3, panelWattage: 550 };
const tower = processed(roof("tower")), clear = processed(roof("nothing")), block = processed(roof("block"));

test("a thin tower's shadow costs far more units than the light it blocks", async () => {
  const r = await tower;
  assert.equal(r.panels.length, 6);
  assert.ok(loss(r.old) < 3.5, `light alone: ${loss(r.old)}`);
  assert.ok(loss(r.energy) > 2 * loss(r.old), `with strings: ${loss(r.energy)}`);
  const v = shadeView(r.energy)!;
  assert.equal(v.electrical, true);
  assert.equal(v.level, "watch");
  assert.ok(v.worst.month === 12 || v.worst.month === 1, "worst in winter");
  assert.equal(v.touched!.n, 6);
  assert.ok(v.panelLevelPct! < v.yearPct && v.panelLevelPct! > v.lightPct!, "panel-level electronics keep part of it");
  assert.ok(r.traced.casters.some((c) => c.name === "Telecom tower" && Math.abs(c.bearing - 135) < 30 && c.aboveM > 15), JSON.stringify(r.traced.casters));
});

test("base + electrical step = the string loss of the same light; the chain holds each once", async () => {
  for (const r of [await tower, await block]) {
    const t = seriesTotal(r.elec.year);
    near(loss(r.energy), (1 - t.string / t.free) * 100, 0.6, "estimate vs string model");
    const steps = r.energy.lossChain!.filter((s) => s.key === "nearShade" || s.key === "shadeElec");
    assert.deepEqual(steps.map((s) => s.key), ["nearShade", "shadeElec"]);
    near((1 - steps.reduce((k, s) => k * (1 - s.pct / 100), 1)) * 100, loss(r.energy), 0.5, "two steps of the chain vs the loss");
    near(r.energy.months.reduce((s, m) => s + m.clean, 0), r.energy.annual.clean, 1.5, "months add up to the year");
    assert.equal(r.energy.annual.noShade, r.old.annual.noShade, "without shade nothing changes");
  }
});

test("a design without shade keeps its figures, to the unit", async () => {
  const r = await clear;
  near(r.energy.annual.clean, r.old.annual.clean, 0.3, "units per kWp");
  const v = shadeView(r.energy)!;
  assert.equal(v.yearPct, 0);
  assert.equal(v.level, "good");
  assert.deepEqual(shadeHints(r.energy), []);
  assert.match(shadeSentence(v), /practically nothing/);
  const k = seriesYear({ ...SITE, panels: r.file.panels, shade: new YearShade(6, 1), mppts: [[[0, 1, 2, 3, 4, 5]]] });
  assert.ok([...k.k!.clear, ...k.k!.cloudy].every((m) => m === null), "factor exactly 1 all year");
});

test("light shade: a small correction, still good", async () => {
  const r = await block;
  assert.ok(loss(r.old) < 1 && loss(r.energy) < 2 && loss(r.energy) > loss(r.old));
  assert.equal(shadeView(r.energy)!.level, "good");
});

test("a string never does better than its panels alone, nor worse than its unshaded part switched out", async () => {
  const r = await tower;
  for (const m of r.elec.year.months) assert.ok(m.string <= m.panel * 1.0001 && m.panel <= m.area * 1.0001 && m.area <= m.free * 1.0001);
  const one = seriesYear({ ...SITE, panels: r.file.panels, shade: r.traced.shade, mppts: [0, 1, 2, 3, 4, 5].map((i) => [[i]]) });
  near(seriesTotal(one).string, seriesTotal(one).panel, seriesTotal(one).free * 1e-5, "one panel per MPPT = panel level");
});

test("shade file: what is written is read back; old codes and a missing file still work", async () => {
  const r = await tower;
  const back = YearShade.read(r.file.panels, r.file.shadeMoments)!;
  const a = seriesTotal(seriesYear({ ...SITE, panels: r.file.panels, shade: back, mppts: r.elec.series.mppts }));
  near((1 - a.string / a.free) * 100, (1 - seriesTotal(r.elec.year).string / seriesTotal(r.elec.year).free) * 100, 0.15, "after a round trip");
  assert.equal(YearShade.read(r.oldFile.panels, undefined), null);
  assert.equal(designStringShade(site, { panels: [] } as never, { mppts: [], groups: [] } as never), null);
});

test("an older version is corrected from its stored codes, close to a new run; asked for processing only when it matters", async () => {
  const r = await tower;
  const c = correctedShade(site, { energyEstimate: r.old, engineering: null }, r.oldFile)!;
  near(loss(c.energy), loss(r.energy), 1, "cheap correction vs traced");
  assert.ok(c.energy.annual.clean < r.old.annual.clean);
  assert.equal(c.energy.annual.noShade, r.old.annual.noShade);
  assert.equal(c.energy.lossChain!.filter((s) => s.key === "shadeElec").length, 1);
  near(c.energy.lossChain!.at(-1)!.value, c.energy.annual.clean * (r.old.lossChain!.at(-1)!.value / r.old.annual.clean), 1.5, "chain ends at the new figure");
  assert.equal(correctedShade(site, { energyEstimate: c.energy, engineering: null }, r.oldFile), null, "never twice");
  const again = withSeries(c.energy, c.energy.series!, c.energy.shade);
  assert.equal(again.annual.clean, c.energy.annual.clean);
  assert.equal(needsReprocessing({ pipelineVersion: 8, energyEstimate: c.energy }), true);
  const free = await clear, cf = correctedShade(site, { energyEstimate: free.old, engineering: null }, free.oldFile)!;
  near(cf.energy.annual.clean, free.old.annual.clean, 0.3, "no shade: nothing to correct");
  assert.equal(needsReprocessing({ pipelineVersion: 8, energyEstimate: cf.energy }), false, "no shade: not processed again");
  assert.equal(needsReprocessing({ pipelineVersion: 7, energyEstimate: cf.energy }), true);
  assert.equal(needsReprocessing({ pipelineVersion: PIPELINE_VERSION, energyEstimate: r.energy }), false);
});

function designFor(r: Awaited<typeof tower>, split: boolean) {
  const { groups } = orientationGroups(r.panels.map((p) => p.normal.toArray() as [number, number, number]), 0, r.heights);
  const mod = defaultModules().reduce((a, b) => (Math.abs(b.wp - 550) < Math.abs(a.wp - 550) ? b : a));
  const inv = split ? { spec: defaultInverters().find((x) => x.mpptCount === 2 && x.acKw >= 3)!, count: 1 } : rankInverters(defaultInverters().map((spec) => ({ spec })), (6 * mod.wp) / 1000, groups.length)[0];
  return suggestDesign(groups, mod, inv.spec, inv.count);
}

test("a saved design brings its own strings: counted once, the shade-free figure stays free of shade", async () => {
  const r = await tower;
  const d = designFor(r, false), ss = designStringShade(site, r.file, d, r.energy)!;
  const f = finalEstimate(site as never, { engineering: { ...d, stringShade: ss }, energyEstimate: r.energy, shadingSummary: null, detectedPanelCount: 6 } as never);
  assert.equal(f.source, "design");
  const v = shadeView(f.estimate)!, base = shadeView(r.energy)!;
  near(v.yearPct, base.yearPct, 0.4, "same stringing, same loss");
  assert.equal(f.estimate!.series!.stringing, "design");
  near(liveFactorOf(f), f.estimate!.annual.noShade / f.base!.annual.noShade, 1e-9, "live factor without shade");
  // six strings of one panel (as with micro-inverters) lose less than the usual stringing assumed before
  const apart = seriesYear({ ...SITE, panels: r.file.panels, shade: r.traced.shade, mppts: [0, 1, 2, 3, 4, 5].map((i) => [[i]]) });
  const g = finalEstimate(site as never, { engineering: { ...d, stringShade: { ...ss, k: apart.k, mppts: [0, 1, 2, 3, 4, 5].map((i) => [[i]]) } }, energyEstimate: r.energy, shadingSummary: null, detectedPanelCount: 6 } as never);
  assert.ok(g.estimate!.annual.clean > f.estimate!.annual.clean, "better stringing gives more than the base assumed");
  near(g.estimate!.annual.noShade, f.estimate!.annual.noShade, 3, "without shade the stringing does not matter");
});

test("an approved older version keeps its figures: no string step in the estimate nor in the saved design", async () => {
  const r = await tower, d = designFor(r, false);
  const old = { rows: [], panelLossPct: 2.6, stringLossPct: 7.6, extraPct: 5 };
  const before = finalEstimate(site as never, { engineering: { ...d, stringShade: old }, energyEstimate: r.old, shadingSummary: null, detectedPanelCount: 6 } as never).estimate!;
  const plain = finalEstimate(site as never, { engineering: { ...d, stringShade: undefined }, energyEstimate: r.old, shadingSummary: null, detectedPanelCount: 6 } as never).estimate!;
  assert.equal(before.series, undefined);
  near(before.annual.clean / plain.annual.clean, 1 - 0.05, 0.006, "the figure it was approved with");
  const v = shadeView(readEstimate(r.old))!;
  assert.equal(v.electrical, false);
  assert.equal(v.level, null, "no good mark on the light alone");
});

test("output at this time follows the string", async () => {
  const r = await tower, sh = new SectionShader(r.engine);
  const normals = r.panels.map((p) => p.normal.toArray() as [number, number, number]);
  const skies = r.file.panels.map((p) => p.skyShade ?? 0), uc = r.groups.map((g) => g.uc);
  let hit = 0;
  for (let h = 7.5; h <= 16; h += 0.25) {
    const date = istDate(SIM_YEAR, 12, 21, h), sun = sunState(date, SITE.lat, SITE.lng);
    const shade = r.panels.map((_, i) => { const s = sh.shade(i, sun.direction); return [s.f, ...s.q]; });
    const k = momentFactor({ ...SITE, date, month: 12, sky: "clear", panels: normals.map((normal, i) => ({ normal, skyShade: skies[i] })), shade, mppts: r.elec.series.mppts });
    assert.ok(k > 0.05 && k <= 1.0001, `factor ${k}`);
    if (shade.every((s) => s[0] === 0)) near(k, 1, 1e-6, "no shade, no loss");
    if (k < 0.9) hit++;
    const o = { ...SITE, date, month: 12, normals, weights: normals.map(() => 1), fractions: shade.map((s) => s[0]), kwp: 3.3, sky: "clear" as const, cleaned: true, uc, skyShade: skies };
    const free = instantOutputKw(o), out = instantOutputKw({ ...o, seriesK: k });
    assert.ok(out <= free + 1e-9);
    if (k < 0.9) near(out / free, k, 0.05, "the factor reaches the meter");
  }
  assert.ok(hit >= 3, `the tower holds the string back for a while (${hit})`);
});

test("hints for the team follow from the figures; customers do not get names of objects", async () => {
  const r = await tower, hints = shadeHints(r.energy).join("\n");
  for (const re of [/When: mostly in .*Dec/, /6 of 6 get shade/, /Telecom tower/, /micro-inverter or optimiser/, /Design Studio/]) assert.match(hints, re);
  const c = customerEstimate(r.energy)!;
  assert.ok(!JSON.stringify(c).includes("Telecom tower"));
  assert.equal(c.annual.clean, r.energy.annual.clean);
  assert.ok(r.energy.shade!.casters!.some((x) => x.name), "the stored estimate keeps them");
});

test("shadows of copies (instanced meshes) count, hidden objects do not", () => {
  const root = roof("nothing"), noon = sunState(istDate(SIM_YEAR, 12, 21, 12), SITE.lat, SITE.lng).direction;
  const area = () => { root.updateMatrixWorld(true); const p = detectPanels(root); return new ShadingEngine(root, p).panelShading(noon).reduce((a, b) => a + b, 0); };
  assert.equal(area(), 0);
  const slab = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.2, 1), new THREE.MeshStandardMaterial(), 9);
  for (let i = 0; i < 9; i++) slab.setMatrixAt(i, new THREE.Matrix4().makeTranslation(1.6 + (i % 3) - 1, 13, 4 + Math.floor(i / 3) - 1));
  slab.name = "awning";
  const holder = new THREE.Group(); holder.add(slab); root.add(holder);
  assert.ok(area() > 0.5, `copies cast shade: ${area()}`);
  holder.visible = false;
  assert.equal(area(), 0, "an object in a hidden group casts none");
});
