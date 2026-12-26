import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { buildDesignScene } from "@/lib/design/build3d";
import { newDesign, newParamBlock, OBSTACLE_PRESETS, type Design } from "@/lib/design/types";
import { rectangle } from "@/lib/design/outline";
import { castKey, Kept, studioHeat, studioHeights } from "@/lib/design/studio-heat";
import { heatAt, heatHeightText, type HeatMap } from "@/lib/scene/heatmap";
import { buildRoofHeat } from "@/lib/scene/roofheat";
import { computeShadeArea, panelHeights, type ShadeArea } from "@/lib/scene/shade-area";
import { detectPanels } from "@/lib/scene/panels";
import { ShadingEngine } from "@/lib/scene/shading";

const LAT = 22.6, LNG = 88.4;
const box = (name: string, w: number, h: number, d: number, x: number, y: number, z: number) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial());
  m.name = name; m.position.set(x, y + h / 2, z);
  return m;
};
/** A 14 × 10 m terrace at 6 m with 8 panels 2.28 m above it, and two higher parts with 5 panels each, higher above them. */
function threeRoofs() {
  const g = new THREE.Group(), row = (n: number, x: number, y: number, z: number) => Array.from({ length: n }, (_, i) => box(`Solar Panel 540Wp#${x}${i}`, 1.13, 0.035, 2.27, x + i * 1.15, y - 0.035, z));
  g.add(box("Land", 60, 0.1, 40, 0, -0.1, 0), box("House", 14, 6, 10, 0, 0, 0), box("House 2", 7, 7.5, 10, 10.5, 0, 0), box("House 3", 7, 9, 10, -10.5, 0, 0),
    ...row(8, -4, 8.28, 0), ...row(5, 8.2, 10.2, 0), ...row(5, -12.8, 12.1, 0));
  g.updateMatrixWorld(true);
  return g;
}
const engineOf = (g: THREE.Object3D) => { g.updateMatrixWorld(true); return new ShadingEngine(g, detectPanels(g)); };
const areaOf = async (engine: ShadingEngine) => { const r = await computeShadeArea({ engine, lat: LAT, lng: LNG, northOffsetDeg: 0, sliceMs: 1e9 }); assert.equal(r?.kind, "area"); return r as ShadeArea; };
const studio = async (d: Design, base: THREE.Object3D | null = null) => {
  const i = { d, base, objs: {}, lib: {} };
  return (await studioHeat({ ...i, heights: await studioHeights(i), at: Math.max(0.3, d.array.structureHeight) }))!;
};

test("heights: the shade-free area, the viewer's and the studio's heat map look from the same height above each roof", async () => {
  const g = threeRoofs(), engine = engineOf(g), area = await areaOf(engine);
  assert.deepEqual(area.surfaces.map((x) => `${x.panels} panels ${x.atM} m`).sort(), ["5 panels 2.7 m", "5 panels 3.1 m", "8 panels 2.28 m"]);
  assert.deepEqual(await panelHeights({ engine, lat: LAT, lng: LNG, northOffsetDeg: 0 }).then((h) => h!.slice(0, 1)), area.surfaces.slice(0, 1).map(({ at, atM, panels }) => ({ at, atM, panels })));
  assert.ok(Math.abs((await buildRoofHeat({ engine, lat: LAT, lng: LNG, maxCells: 500 }))!.at - 2.7) < 0.05, "the middle of all of them");
  const viewer = (await buildRoofHeat({ engine, lat: LAT, lng: LNG, maxCells: 5000, heights: area.surfaces }))!;
  const own = await studio({ ...newDesign(LAT, LNG, 540), base: { versionId: "v", number: 1, northOffsetDeg: 0, hidden: [] } }, g);
  for (const h of [viewer, own]) { assert.equal(h.at, 2.28); assert.deepEqual(h.atRange, [2.28, 3.1]); }
  assert.deepEqual([...own.loss], [...viewer.loss], "the same colours");
});

test("heights: each roof by its own, also when a low one is shaded by what the high one looks over", async () => {
  // a 2.5 m wall south of both roofs: 2.28 m above the terrace it takes sun, 3 m above the other roof none at all
  const g = new THREE.Group(), panels = (n: number, x: number, y: number) => Array.from({ length: n }, (_, i) => box(`Solar Panel 540Wp#${x}${i}`, 1.13, 0.035, 2.27, x + i * 1.15, y, -2));
  g.add(box("Land", 60, 0.1, 40, 0, -0.1, 0), box("House", 12, 6, 10, -6.5, 0, 0), box("House 2", 12, 7, 10, 6.5, 0, 0), box("Wall", 12, 2.5, 0.2, -6.5, 6, 4.8), box("Wall 2", 12, 2.5, 0.2, 6.5, 7, 4.8),
    ...panels(6, -9.5, 7), ...panels(4, 4, 10));
  const h = (await buildRoofHeat({ engine: engineOf(g), lat: LAT, lng: LNG, maxCells: 1500, heights: (await areaOf(engineOf(g))).surfaces }))!;
  assert.ok(heatAt(h, [-6.5, 4]).loss > 0.3, `${heatAt(h, [-6.5, 4]).loss}`);
  assert.equal(heatAt(h, [6.5, 4]).loss, 0);
});

test("studio: a drawn design's map is at the height of its panels, as in the viewer later; without panels at the height set for new ones", async () => {
  const d = newDesign(LAT, LNG, 540);
  d.building = { ...d.building, outline: rectangle(12, 10) };
  d.obstacles.push({ ...OBSTACLE_PRESETS.stair, id: "s", x: 4, z: 3 });
  d.array = { ...d.array, structureHeight: 1.2 };
  assert.equal((await studio(d)).at, 1.2);
  const b = newParamBlock(d.array, -2, 0, 1, 4);
  b.height = 2.1;
  d.blocks = [b];
  const area = await areaOf(engineOf(buildDesignScene(d))), h = await studio(d);
  assert.ok(area.surfaces[0].atM > 2.1 && h.at === area.surfaces[0].atM, `${h.at} and ${area.surfaces[0].atM}`);
});

test("studio: the map is kept until something that counts changes", async () => {
  const d = newDesign(LAT, LNG, 540);
  d.building.outline = rectangle(8, 6);
  const key = castKey(d);
  assert.equal(castKey({ ...d, units: "mm", inverter: { name: "x", kw: 5 }, building: { ...d.building, colors: { roof: "#fff" }, joined: true } }), key);
  const other: Design[] = [{ ...d, obstacles: [{ ...OBSTACLE_PRESETS.tank, id: "t", x: 0, z: 0 }] }, { ...d, site: { ...d.site, lat: 23 } }, { ...d, building: { ...d.building, parapet: 0.5 } },
    { ...d, objects: [{ id: "o", url: "/api/team/objects/aaaaaaaaaaaa/model", name: "Tree", category: "tree", x: 1, z: 1, rot: 0, scale: [1, 1, 1] } as unknown as NonNullable<Design["objects"]>[number]] }];
  for (const x of other) assert.notEqual(castKey(x), key);

  const kept = new Kept<HeatMap | null>(2);
  let made = 0, wanted = "a";
  const make = async (cancelled: () => boolean) => { made++; await new Promise((r) => setTimeout(r, 5)); return cancelled() ? null : ({ at: made } as HeatMap); };
  const get = (k: string) => kept.get(k, make, () => wanted !== k);
  const [one, two] = await Promise.all([get("a"), get("a")]);
  assert.ok(one && one === two && made === 1);
  assert.equal(await get("a"), one); assert.equal(made, 1, "switched off and on: the same one");
  const stopped = get("b"); // no longer wanted while it is being made
  assert.equal(await stopped, null);
  wanted = "b";
  assert.ok(await get("b"), "a stopped one is made again");
  assert.equal(made, 3);
});

test("heat map: the height in words", () => {
  const fmt = (m: number) => `${m.toFixed(1)} m`;
  assert.equal(heatHeightText({ at: 2.28 }, fmt), "2.3 m");
  assert.equal(heatHeightText({ at: 2.28, atRange: [0.1, 2.28] }, fmt), "0.1 m to 2.3 m");
  assert.equal(heatHeightText({ at: 2.28, atRange: [2.26, 2.28] }, fmt), "2.3 m");
});
