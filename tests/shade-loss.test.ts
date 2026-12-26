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
import { momentFactor, mpptPower, seriesTotal, seriesYear, withSeries, YearShade } from "@/lib/energy/shadeloss";
import { customerEstimate, lightOnlyNote, shadeHints, shadeSentence, shadeView } from "@/lib/energy/shade-view";
import { correctedShade, healShadeLosses, needsReprocessing } from "@/lib/processing/shade-heal";
import { customerVersion } from "@/lib/projects";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { momentsFor, traceYear } from "@/lib/scene/yearshade";
import { isFullCell } from "@/lib/engineering/module-model";
import { evaluate } from "@/lib/engineering/calc";
import { designYield } from "@/lib/engineering/sim";
import { PIPELINE_VERSION } from "@/lib/processing/version";
import { designStringShade, versionGroups, versionStringShade } from "@/lib/engineering/store";
import { buildStringPlan } from "@/lib/engineering/stringplan";
import { panelShade, stringShading } from "@/lib/engineering/stringshade";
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

test("older shade codes: the open electrical page works out the same units as the saved design", async () => {
  const r = await tower, d = designFor(r, true), v = { panelsKey: "test/open-editor-panels.json", energyEstimate: r.old };
  await storage().put(v.panelsKey, Buffer.from(JSON.stringify(r.oldFile)), { contentType: "application/json" });
  try {
    const g = await versionGroups(site, v, { site, estimate: readEstimate(r.old) }), area = g.shadeArea;
    // as components/engineering/EngineeringEditor.tsx does it
    const shade = panelShade(g.shapes, g.shadeMoments, area ? (m) => area[m] : undefined)!.shade;
    const open = stringShading(buildStringPlan(g.shapes, g.of, d, 0), g.shapes, SITE, shade, d.module)!, saved = (await versionStringShade(site, v, d))!;
    const units = (ss: typeof open) => finalEstimate(site as never, { engineering: { ...d, stringShade: ss }, energyEstimate: r.old, shadingSummary: null, detectedPanelCount: 6 } as never).annualKwh;
    assert.equal(units(open), units(saved));
    assert.deepEqual(open.k, saved.k);
  } finally { await storage().delete(v.panelsKey); }
});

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

test("strings in parallel on one MPPT: the current at a common voltage is the curve's own, also across a bypass step", () => {
  // the same strip curve, solved by halving at every voltage
  const VT = 0.043, RS = 0.045, VB = 0.03, I0 = 1 / (Math.exp(1 / VT) - 1);
  const strip = (c: number, i: number) => (i >= c ? -VB : Math.max(-VB, VT * Math.log(1 + (c - i) / I0) - i * RS));
  type S = [number, number][];
  const at = (s: S, v: number) => { let lo = 0, hi = 1.2; for (let k = 0; k < 40; k++) { const i = (lo + hi) / 2; if (s.reduce((a, [c, n]) => a + n * strip(c, i), 0) >= v) lo = i; else hi = i; } return lo; };
  const exact = (ss: S[]) => { const n = Math.max(...ss.map((s) => s.reduce((a, x) => a + x[1], 0))); let best = 0; for (let v = 0.3; v < n + 1; v += 0.02) best = Math.max(best, v * ss.reduce((a, s) => a + at(s, v), 0)); return best; };
  const cases: S[][] = [
    [[[1, 20], [0.4, 10]], [[1, 30]]], // one strip of every panel of a string of 10 at 0.4 sun: 7 % too high before
    [[[1, 5], [0.3, 10]], [[1, 15]]], [[[1, 29], [0.2, 1]], [[1, 30]], [[1, 30]]], [[[1, 12], [0.7, 6], [0.25, 12]], [[1, 20], [0.5, 10]]], [[[1, 15]], [[1, 12]]],
  ];
  for (const c of cases) near(mpptPower(c) / exact(c), 1, 0.006, JSON.stringify(c));
});

/** Ten panels in a row behind a parapet: it shades the whole lower edge at once in winter. */
function parapet() {
  const root = new THREE.Group(), glass = Object.assign(new THREE.MeshStandardMaterial(), { name: "solar cell" });
  const add = (w: number, h: number, d: number, x: number, y: number, z: number, name: string, m = new THREE.MeshStandardMaterial()) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); o.name = name; root.add(o); return o; };
  add(16, 9, 9, 0, 4.5, 0, "house");
  for (let i = 0; i < 10; i++) add(1.134, 0.035, 2.278, (i - 4.5) * 1.16, 9.5, 1, `Solar Panel ${i + 1}`, glass).rotation.x = (15 * Math.PI) / 180;
  add(16, 1.2, 0.2, 0, 9.6, 3.2, "parapet");
  root.updateMatrixWorld(true);
  return root;
}
const walled = processed(parapet());

test("big roofs: never one day a month alone; two moments keep every month of a parapet's shade", async () => {
  for (const n of [1, 60, 61, 200, 201, 3000]) assert.ok(momentsFor(n) >= 2, `${n} panels`);
  const r = await walled, mppts = r.elec.series.mppts;
  assert.equal(r.panels.length, 10);
  const run = async (moments: number) => seriesYear({ ...SITE, panels: r.file.panels, shade: (await traceYear(r.engine, { ...SITE, moments })).shade, mppts }).months.map((m) => (1 - m.string / m.free) * 100);
  const [one, two, eight] = [await run(1), await run(2), await run(8)];
  const worst = (a: number[]) => Math.max(...a.map((x, i) => Math.abs(x - eight[i])));
  assert.ok(worst(two) < 4 && worst(two) < worst(one), `two ${worst(two)}, one ${worst(one)}`);
});

test("a module of full cells loses more to a shadow on its lower edge; a design with one is counted so", async () => {
  for (const [m, full] of [[{ cells: "144 half-cut" }, false], [{ cells: "72" }, true], [{ cells: "60 cells (6 × 10)" }, true], [{ cells: "" }, false], [{ cells: "132 half-cut (210R)" }, false], [{ cells: "72", cellLayout: "Twin half cells" }, false], [{ cells: "72", cellLayout: "Full cells" }, true], [{ cells: "156" }, false]] as const)
    assert.equal(isFullCell(m), full, JSON.stringify(m));
  for (const m of defaultModules()) assert.equal(isFullCell(m), false, m.model);
  const r = await walled, { groups } = orientationGroups(r.panels.map((p) => p.normal.toArray() as [number, number, number]), 0, r.heights);
  const mod = defaultModules().find((m) => m.wp === 550)!, inv = rankInverters(defaultInverters().map((spec) => ({ spec })), 5.5, 1)[0], d = suggestDesign(groups, mod, inv.spec, inv.count);
  const half = designStringShade(site, r.file, d, r.energy)!, full = designStringShade(site, r.file, { ...d, module: { ...d.module, cells: "72" } }, r.energy)!;
  assert.equal(half.fullCell, undefined);
  assert.equal(full.fullCell, true);
  assert.ok(full.stringLossPct > half.stringLossPct * 1.2, `${full.stringLossPct} vs ${half.stringLossPct}`);
  assert.equal(full.panelLossPct, half.panelLossPct, "the light is the same");
  const f = finalEstimate(site as never, { engineering: { ...d, stringShade: full }, energyEstimate: r.energy, shadingSummary: null, detectedPanelCount: 10 } as never);
  assert.equal(f.estimate!.series!.fullCell, true, "for the output at this time");
});

test("leaving the dark panels out of the strings never gives more than a month without shade", async () => {
  const r = await clear, d = designFor(r, false);
  // an extreme: half the panels dark all year in the estimate, and none of them wired
  const clean = 0.55, e: EnergyEstimate = { ...r.energy, months: r.energy.months.map((m) => ({ ...m, clean: m.clean * clean, eArray: m.eArray! * clean })), profileClearDc: r.energy.profileClearDc!.map((a) => a.map((x) => x * clean)), profileCloudyDc: r.energy.profileCloudyDc!.map((a) => a.map((x) => x * clean)) };
  const k = { clear: Array(12).fill(Array(r.energy.profile[0].length).fill(2.2)), cloudy: Array(12).fill(null) };
  const res = evaluate(d, { ...SITE, energy: e, panelsAvailable: 6, stringShade: { rows: [], panelLossPct: 0, stringLossPct: 0, extraPct: 0, panelPct: [], k } });
  const y = designYield(e, res.yieldModel!)!;
  y.months.forEach((m, i) => assert.ok(m.shade * clean <= 1.001, `month ${i + 1}: ${m.shade}`));
});

test("words: no shade is said in one sentence; an approved older design says where its string loss is", async () => {
  const free = shadeView((await clear).energy)!, r = await tower;
  assert.equal(free.none, true);
  assert.equal(shadeView(r.energy)!.none, false);
  assert.equal(shadeView(r.energy)!.rough, false);
  assert.equal(shadeView(correctedShade(site, { energyEstimate: r.old, engineering: null }, r.oldFile)!.energy)!.rough, true, "from one day a month: said so");
  const d = designFor(r, false), old = { rows: [], panelLossPct: 2.6, stringLossPct: 7.6, extraPct: 5 };
  const f = finalEstimate(site as never, { engineering: { ...d, stringShade: old }, energyEstimate: r.old, shadingSummary: null, detectedPanelCount: 6 } as never).estimate!;
  assert.equal(shadeView(f)!.stringsInUnits, true);
  assert.match(lightOnlyNote(shadeView(f)!), /counted in the units/);
  assert.equal(shadeView(readEstimate(r.old))!.stringsInUnits, false);
});

test("after an update the version the customer sees is corrected too, not only the newest", async () => {
  const r = await tower, d = designFor(r, false), tag = `sl${Date.now().toString(36)}`;
  const u = await db.user.create({ data: { name: "Shade Tester", email: `${tag}@test.local`, role: "DESIGNER", passwordHash: "x" }, select: { id: true } });
  const p = await db.project.create({ data: { code: `P-${tag}`, customerName: "Test Customer", customerMobile: "+919800000001", address: "1 Sample Road", latitude: SITE.lat, longitude: SITE.lng, northOffsetDeg: 0, shareToken: tag, createdById: u.id } });
  const key = `tests/${tag}/panels.json`;
  await storage().put(key, Buffer.from(JSON.stringify(r.oldFile)), { contentType: "application/json" });
  const mk = (number: number, o: object) => db.designVersion.create({ data: { projectId: p.id, number, status: "READY", pipelineVersion: 8, processedAt: new Date(), panelsKey: key, originalKey: key, originalFormat: "GLB", originalFilename: "t.glb", originalBytes: 1, uploadedById: u.id, detectedPanelCount: 6, energyEstimate: r.old as never, ...o } });
  try {
    const locked = await mk(1, { engineering: d as never, lockedAt: new Date() }), seen = await mk(2, { engineering: d as never }), newest = await mk(3, {});
    assert.equal((await customerVersion(p.id))!.id, seen.id);
    await healShadeLosses();
    const at = async (id: string) => (await db.designVersion.findUnique({ where: { id }, select: { energyEstimate: true } }))!.energyEstimate as unknown as EnergyEstimate;
    assert.ok((await at(seen.id)).series, "the customer's version");
    assert.ok((await at(newest.id)).series, "the newest");
    assert.equal((await at(locked.id)).series, undefined, "an approved one stays as approved");
  } finally {
    await db.projectEvent.deleteMany({ where: { projectId: p.id } });
    await db.designVersion.deleteMany({ where: { projectId: p.id } });
    await db.project.delete({ where: { id: p.id } });
    await db.user.delete({ where: { id: u.id } });
    await storage().delete(key).catch(() => {});
  }
});

test("the electrical page of an approved version shows the string loss it was approved with", async () => {
  const React = await import("react");
  (globalThis as { React?: unknown }).React = React; // the components are compiled with the classic JSX runtime here
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { EngineeringEditor } = await import("@/components/engineering/EngineeringEditor");
  const r = await tower, d = designFor(r, false), n = r.panels.length;
  const found = orientationGroups(r.panels.map((p) => p.normal.toArray() as [number, number, number]), 0, r.heights);
  const approved = { rows: [{ no: 1, inverter: 1, mppt: 1, panels: n, shadedPanels: 4, worst: { pos: 6, lossPct: 5 }, panelLossPct: 1.1, stringLossPct: 3.3, }], panelLossPct: 1.1, stringLossPct: 3.3, extraPct: 2.2, panelPct: [] };
  const html = (locked: boolean) => renderToStaticMarkup(React.createElement(AppRouterContext.Provider, { value: { push() {}, refresh() {} } as never }, React.createElement(EngineeringEditor, {
    versionId: "v", projectId: "p", versionNumber: 1, locked, canEdit: true, ...SITE, energy: r.old, shadingPct: 1, panelsAvailable: n,
    modules: [], inverters: [], groups: found.groups, of: found.of, shapes: r.oldFile.panels, initial: { ...d, stringShade: approved }, saved: true, title: { code: "T", customer: "Test", date: "today" },
  } as never)));
  assert.match(html(true), /3\.3 % lost/);
  assert.doesNotMatch(html(false), /3\.3 % lost/, "an open design is worked out again");
});
