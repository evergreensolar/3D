import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { detectPanels } from "@/lib/scene/panels";
import { ShadingEngine } from "@/lib/scene/shading";
import { sunState, SIM_YEAR } from "@/lib/scene/sun";
import { istDate } from "@/lib/time";

const LAT = 22.6213, LNG = 88.4231;

async function loadSample(): Promise<THREE.Object3D> {
  const buf = readFileSync("public/samples/sample-rooftop.glb");
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Promise((res, rej) => new GLTFLoader().parse(ab, "", (g) => res(g.scene), rej));
}

test("sample model: panel detection and shading", async () => {
  const root = await loadSample();
  root.updateMatrixWorld(true);
  const panels = detectPanels(root);
  assert.equal(panels.length, 12);
  for (const p of panels) {
    assert.ok(Math.abs(p.area - 2.45) < 0.05, `panel area ${p.area}`); // glass of a 1134×2278 mm module
    assert.ok(p.normal.z > 0.2 && p.normal.y > 0.9, "panels face south, tilted ~15°");
  }
  const engine = new ShadingEngine(root, panels);
  const at = (m: number, d: number, h: number) => engine.areaShadedPct(engine.panelShading(sunState(istDate(SIM_YEAR, m, d, h), LAT, LNG).direction));
  assert.equal(at(11, 21, 11), 0, "clear late-morning sun");
  assert.ok(at(12, 21, 15) > 5, "winter afternoon: neighbour building to the west shades the array");
  assert.equal(at(12, 21, 21), 100, "night counts as fully shaded");
  const s = engine.yearlySummary(LAT, LNG, 0);
  assert.equal(s.months.length, 12);
  const dec = s.months[11].shadedPct, jun = s.months[5].shadedPct;
  assert.ok(dec > jun, `winter (${dec}%) has more shade than summer (${jun}%)`);
});

test("sample model: layout measurement and generation estimate", async () => {
  const { measureLayout } = await import("@/lib/scene/layout");
  const { estimateEnergy } = await import("@/lib/energy/model");
  const root = await loadSample();
  root.updateMatrixWorld(true);
  const panels = detectPanels(root);
  const engine = new ShadingEngine(root, panels);
  const layout = measureLayout(panels, engine, 0);
  assert.equal(layout.tiltDeg, 15);
  assert.equal(layout.azimuthDeg, 180, "faces due south");
  assert.ok(layout.structureHeightM! >= 2.0 && layout.structureHeightM! <= 2.4, `structure ${layout.structureHeightM} m`);
  assert.equal(layout.structureType, "Elevated structure");

  const { panelHeights } = await import("@/lib/scene/layout");
  const { panelSkyShade } = await import("@/lib/scene/shading");
  const { ucFor } = await import("@/lib/energy/losschain");
  const heights = panelHeights(panels, engine);
  const sky = panelSkyShade(engine);
  assert.equal(sky.length, panels.length);
  assert.ok(sky.every((x) => x >= 0 && x < 0.5), `sky-view loss per panel ${sky}`);
  assert.ok(heights.every((h) => h === null || ucFor(h) === 29), `elevated structure → Uc 29 (${heights})`);
  const e = estimateEnergy({
    lat: LAT, lng: LNG, northOffsetDeg: 0,
    panels: panels.map((p, i) => ({ normal: [p.normal.x, p.normal.y, p.normal.z] as [number, number, number], skyShade: sky[p.index], uc: ucFor(heights[i]) })),
    shadeAt: (m, h) => engine.panelShading(sunState(istDate(SIM_YEAR, m, 21, h), LAT, LNG).direction),
  });
  // West Bengal: roughly 3.4–3.9 units per kWp per day (P50, average year)
  assert.ok(e.annual.clean > 1100 && e.annual.clean < 1450, `clean ${e.annual.clean} (P50 rev 4)`);
  assert.ok(e.annual.dirty < e.annual.clean && e.annual.clean <= e.annual.noShade, JSON.stringify(e.annual));
  assert.ok(e.annual.clean / e.annual.dirty > 1.04, "cleaning is worth several percent");
  assert.ok(e.months[3].clean > e.months[6].clean, "April generates more than monsoon July");
  assert.equal(e.profile[0][0], 0, "no output at 5 AM in January");
  assert.equal(e.rev, 4);
  assert.ok(e.lossChain && e.lossChain.length > 10, "loss chain stored");
  assert.ok(e.annual.p90! < e.annual.clean, `P90 ${e.annual.p90} below P50 ${e.annual.clean}`);
  assert.ok(e.performanceRatio > 0.7 && e.performanceRatio < 0.85, `PR ${e.performanceRatio}`);
  console.log("sample P50", e.annual.clean, "P90", e.annual.p90, "PR", e.performanceRatio, "sky-view loss", sky.slice(0, 4), "heights", heights.slice(0, 4));
});

test("panels are found by shape when nothing is named 'Solar Panel'", async () => {
  const root = await loadSample();
  let i = 0;
  root.traverse((o) => {
    o.name = `Component#${i++}`;
    o.userData = {};
    const m = (o as THREE.Mesh).material as THREE.Material | undefined;
    if (m) m.name = `Material${i}`;
  });
  root.updateMatrixWorld(true);
  const panels = detectPanels(root);
  assert.equal(panels.length, 12, "all 12 modules recognised by their size");
  for (const p of panels) assert.ok(p.area > 2.3 && p.area < 2.7, `area ${p.area}`);
});

test("no panels → report data stays finite", async () => {
  const { estimateEnergy } = await import("@/lib/energy/model");
  const e = estimateEnergy({ lat: LAT, lng: LNG, northOffsetDeg: 0, panels: [], shadeAt: () => [] });
  assert.ok(Number.isFinite(e.annual.clean) && Number.isFinite(e.performanceRatio));
});

test("designer tags decide the panels and their Wp", async () => {
  const { nodePath, nodeAtPath } = await import("@/lib/scene/panels");
  const root = await loadSample();
  root.updateMatrixWorld(true);
  const auto = detectPanels(root);
  assert.ok(auto.every((p) => p.path !== undefined), "name-detected panels carry a node path");
  const tags = auto.slice(0, 3).map((p, i) => ({ path: p.path!, wp: i === 0 ? 550 : 615 }));
  const tagged = detectPanels(root, tags);
  assert.equal(tagged.length, 3);
  assert.deepEqual(tagged.map((p) => p.wp).sort(), [550, 615, 615]);
  const n = nodeAtPath(root, tags[1].path)!;
  assert.equal(nodePath(root, n), tags[1].path, "paths round-trip");
});

test("panels named 'Module' are recognised", async () => {
  const root = await loadSample();
  let k = 0;
  root.traverse((o) => { if (/Solar/i.test(o.name) || /Solar/i.test(o.userData?.name ?? "")) { o.name = `WAAREE_615_Module#${++k}`; o.userData = {}; } });
  root.updateMatrixWorld(true);
  const panels = detectPanels(root);
  assert.equal(panels.length, 12);
  assert.ok(panels[0].name.includes("Module"));
});

test("panel size includes the frame, not only the glass", async () => {
  const THREE = await import("three");
  const root = new THREE.Group();
  const panel = new THREE.Group();
  panel.name = "Solar Panel 615Wp";
  const mat = new THREE.MeshBasicMaterial();
  // glass 2319 × 1047 inset in a 2382 × 1134 aluminium frame whose top lip is 1 mm above the glass
  const glass = new THREE.Mesh(new THREE.BoxGeometry(2.319, 0.004, 1.047), mat);
  glass.position.y = -0.003;
  panel.add(glass);
  const bar = (w: number, d: number, x: number, z: number) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.035, d), mat); m.position.set(x, -0.0175, z); panel.add(m); };
  bar(2.382, 0.0435, 0, 0.5453); bar(2.382, 0.0435, 0, -0.5453); bar(0.0315, 1.134, 1.17525, 0); bar(0.0315, 1.134, -1.17525, 0);
  panel.position.y = 3; panel.rotation.x = 0.26;
  root.add(panel);
  root.updateMatrixWorld(true);
  const [p] = detectPanels(root);
  assert.ok(p, "panel found");
  assert.ok(p.sizeMm && Math.abs(p.sizeMm[0] - 2382) <= 3 && Math.abs(p.sizeMm[1] - 1134) <= 3, `size ${p.sizeMm}`);
  const groups = new Set(Array.from(p.sampleGroups ?? []));
  assert.equal(groups.size, 6, "samples spread over 3 bypass sections × 2 halves");
});

test("sample model: shade counted string by string", async () => {
  const { PROFILE_HOURS } = await import("@/lib/energy/model");
  const { serializePanels } = await import("@/lib/scene/panels");
  const { planFromPanels } = await import("@/lib/engineering/stringplan");
  const { stringShading } = await import("@/lib/engineering/stringshade");
  const root = await loadSample();
  root.updateMatrixWorld(true);
  const panels = detectPanels(root);
  const engine = new ShadingEngine(root, panels);
  const file = serializePanels(panels);
  const codes = panels.map(() => [] as string[]);
  for (let m = 1; m <= 12; m++) for (const h of PROFILE_HOURS) {
    const r = engine.panelShadingDetail(sunState(istDate(SIM_YEAR, m, 21, h), LAT, LNG).direction);
    r.codes.forEach((c, i) => codes[i].push(c));
  }
  file.panels.forEach((x, i) => { x.bypass = codes[i].join(""); });
  const groups = [{ id: "A", label: "South", tilt: 15, azimuth: 180, count: 12, normal: [0, 1, 0] as [number, number, number] }];
  const one = { groups, inverter: { mpptCount: 1 } as never, mppts: [{ strings: [{ segments: [{ group: "A", count: 12 }] }] }] };
  const ss = stringShading(planFromPanels(file.panels, one, 0), file.panels, { lat: LAT, lng: LNG, northOffsetDeg: 0 })!;
  assert.ok(ss, "string shading worked out");
  assert.equal(ss.rows.length, 1);
  assert.ok(ss.panelLossPct > 0, `panel-by-panel ${ss.panelLossPct}`);
  assert.ok(ss.stringLossPct > ss.panelLossPct, `string ${ss.stringLossPct} > panel ${ss.panelLossPct}`);
  assert.ok(ss.extraPct > 0);
  assert.equal(ss.panelPct.length, 12);
  // the same panels on two strings: the shaded end is on its own string
  const two = { ...one, inverter: { mpptCount: 2 } as never, mppts: [{ strings: [{ segments: [{ group: "A", count: 6 }] }] }, { strings: [{ segments: [{ group: "A", count: 6 }] }] }] };
  const ss2 = stringShading(planFromPanels(file.panels, two, 0), file.panels, { lat: LAT, lng: LNG, northOffsetDeg: 0 })!;
  assert.equal(ss2.rows.length, 2);
  console.log("one string", ss.panelLossPct, ss.stringLossPct, "two strings", ss2.rows.map((r) => [r.panelLossPct, r.stringLossPct]), "sample size", panels[0].sizeMm);
});

test("glass that runs under the frame lip is not counted as shade", async () => {
  const THREE = await import("three");
  // A module like many SketchUp models: the glass sheet runs 2 cm under a 35 mm frame whose top is 3 cm
  // above the glass. Points of the glass hidden under the frame never see the sun; they are not "shade".
  const root = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial();
  for (let k = 0; k < 3; k++) {
    const mod = new THREE.Group();
    mod.name = `Solar Panel ${k + 1}`;
    mod.position.set(k * 1.15, 2, 0);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(1.13, 0.004, 2.27), mat);
    glass.name = "Glass";
    mod.add(glass);
    const bar = (w: number, d: number, x: number, z: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.035, d), mat);
      m.name = "Frame";
      m.position.set(x, 0.0125, z); // top 3 cm above the glass
      mod.add(m);
    };
    bar(0.04, 2.27, -0.565 + 0.0, 0); bar(0.04, 2.27, 0.565, 0);
    bar(1.13, 0.04, 0, -1.135); bar(1.13, 0.04, 0, 1.135);
    root.add(mod);
  }
  root.updateMatrixWorld(true);
  const panels = detectPanels(root);
  assert.equal(panels.length, 3);
  const engine = new ShadingEngine(root, panels);
  for (const h of [9, 12, 15]) {
    const f = engine.panelShading(sunState(istDate(SIM_YEAR, 3, 21, h), LAT, LNG).direction);
    assert.deepEqual(Array.from(f), [0, 0, 0], `open sky at ${h}:00 → no shade, got ${Array.from(f)}`);
  }
  // A real wall right beside the first module (5 cm gap, 1 m tall) still shades it in the afternoon.
  const wall = new THREE.Mesh(new THREE.BoxGeometry(0.25, 1, 3), mat);
  wall.name = "Parapet";
  wall.position.set(-0.565 - 0.02 - 0.05 - 0.125, 2.5, 0);
  root.add(wall);
  root.updateMatrixWorld(true);
  const withWall = new ShadingEngine(root, panels);
  const f = withWall.panelShading(sunState(istDate(SIM_YEAR, 3, 21, 16), LAT, LNG).direction);
  assert.ok(f[0] > 0.1, `wall beside the module shades it at 4 PM (${f[0]})`);
  assert.equal(f[2], 0, "the far module stays clear");
});
