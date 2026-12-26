import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { newDesign, newParamBlock, OBSTACLE_PRESETS, type LibraryBlock } from "@/lib/design/types";
import { autoFillBlocks, blockCorners, blockIssues, blockProblems, blockStats, designStats, libraryModuleList, paramLegs, shedOf, standAt, standingIssue, migrateDesign, paramPanels, pointInPolygon, roofTopAt } from "@/lib/design/layout";
import { buildDesignScene } from "@/lib/design/build3d";
import { detectPanels, wpFromName } from "@/lib/scene/panels";
import { measureLayout } from "@/lib/scene/layout";
import { ShadingEngine } from "@/lib/scene/shading";
import { fmtArea, fmtLen, parseLen, fromFtIn } from "@/lib/design/units";

function sample() {
  const d = newDesign(22.6, 88.4, 615);
  d.building.outline = [[-5, -6], [5, -6], [5, 6], [-5, 6]]; // 10 m × 12 m roof
  d.building.floors = 3;
  return d;
}

test("feet-inches input and display", () => {
  assert.equal(fmtLen(fromFtIn(40, 6), "ft"), "40′ 6″");
  assert.ok(Math.abs(parseLen("40' 6\"", "ft")! - fromFtIn(40, 6)) < 1e-9);
  assert.ok(Math.abs(parseLen("40 6", "ft")! - fromFtIn(40, 6)) < 1e-9);
  assert.equal(parseLen("12.5m", "ft"), 12.5);
  // every length the studio writes can be read back, half inches too (a tank 8′ 2½″ high)
  assert.ok(Math.abs(parseLen("8′ 2½″", "ft")! - fromFtIn(8, 2.5)) < 1e-9);
  assert.ok(Math.abs(parseLen("½″", "ft")! - fromFtIn(0, 0.5)) < 1e-9);
  for (const u of ["ft", "m", "mm"] as const) for (let m = 0.05; m < 12; m += 0.037) assert.ok(Math.abs(parseLen(fmtLen(m, u), u)! - m) < 0.0065, `${m} ${u}`);
  assert.equal(fmtArea(10, "ft"), "108 ft²");
  assert.equal(fmtArea(10, "mm"), "10.0 m²");
  assert.equal(parseLen("12.5", "m"), 12.5);
});

test("auto-fill creates blocks inside the roof; obstacles reduce them", () => {
  const d = sample();
  d.blocks = autoFillBlocks(d);
  const before = designStats(d, {}).panels;
  assert.ok(before >= 20, `placed ${before}`);
  for (const b of d.blocks) if (b.kind === "param") for (const p of paramPanels(b)) for (const c of p.corners) assert.ok(pointInPolygon(c, d.building.outline));
  d.obstacles.push({ ...OBSTACLE_PRESETS.stair, id: "s", x: 2, z: 0 });
  d.blocks = autoFillBlocks(d);
  assert.ok(designStats(d, {}).panels < before);
});

test("block outside the roof is flagged; +/- panels changes the count", () => {
  const d = sample();
  const b = newParamBlock(d.array, 0, 0, 2, 3);
  d.blocks = [b];
  assert.equal(designStats(d, {}).panels, 6);
  assert.deepEqual(blockIssues(d, b, {}), []);
  b.cols = 4; b.removed = ["0:0"];
  assert.equal(designStats(d, {}).panels, 7);
  b.x = 4; // half over the edge
  assert.ok(blockIssues(d, b, {}).includes("Hangs over the roof edge"));
});

test("a structure stands wholly on one roof or wholly on the ground, never over an edge", () => {
  const d = sample();
  const b = newParamBlock(d.array, 0, 0, 2, 3);
  const corners = () => blockCorners(b, {});
  assert.equal(standingIssue(d, corners()), null); // inside the roof
  b.x = 5; assert.equal(standingIssue(d, corners()), "Hangs over the roof edge");
  b.x = 20; assert.equal(standingIssue(d, corners()), null); // fully on the ground
  assert.equal(standAt(d, [20, 0]), 0); // and it stands on the ground, not at roof height
  // another roof: a 6 m block drawn on the ground next to the building
  d.sketch = { lines: [], solids: [{ id: "s1", name: "Shed", outline: [[15, -4], [25, -4], [25, 4], [15, 4]], holes: [], h: 6, onRoof: false }] };
  assert.equal(standingIssue(d, corners()), null);
  assert.equal(standAt(d, [20, 0]), 6);
  b.x = 15; assert.equal(standingIssue(d, corners()), "Hangs over the roof edge"); // half on the shed, half on the ground
  // a big structure on the ground with the roof poking into its middle
  const big = newParamBlock(d.array, 0, 0, 20, 30);
  assert.equal(standingIssue(d, blockCorners(big, {})), "Hangs over the roof edge");
  // L-shaped roof: corners all inside, but the notch cuts through the structure
  const l = sample();
  l.building.outline = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]];
  assert.equal(standingIssue(l, [[3, 3], [6, 3], [6, 3.8], [3.8, 3.8], [3.8, 6], [3, 6]]), null);
  assert.equal(standingIssue(l, [[3, 3], [6, 3], [6, 6], [3, 6]]), "Hangs over the roof edge");
});

test("studio model goes through the normal pipeline, with Wp from panel names", () => {
  const d = sample();
  d.array.tilt = 20;
  d.array.structureHeight = 1.8;
  d.blocks = [newParamBlock(d.array, 0, 0, 2, 3), { ...newParamBlock(d.array, 0, 4, 1, 2), wp: 550 }];
  const scene = buildDesignScene(d);
  const panels = detectPanels(scene);
  assert.equal(panels.length, 8);
  const wps = panels.map((p) => wpFromName(p.name)).sort();
  assert.deepEqual(wps.filter((w) => w === 550).length, 2);
  assert.deepEqual(wps.filter((w) => w === 615).length, 6);
  const layout = measureLayout(panels, new ShadingEngine(scene, panels), 0);
  assert.equal(layout.tiltDeg, 20);
  assert.equal(layout.azimuthDeg, 180);
  assert.ok(Math.abs(layout.structureHeightM! - 1.8) <= 0.25, `structure ${layout.structureHeightM}`);
});

test("east-facing block faces east; sloped roof rises up-slope", () => {
  const d = sample();
  d.blocks = [{ ...newParamBlock(d.array, 0, 0, 1, 3), facing: 90 }];
  const panels = detectPanels(buildDesignScene(d));
  assert.ok(panels[0].normal.x > 0.2 && Math.abs(panels[0].normal.z) < 0.05);
  d.building.roof = { type: "mono", slopeDeg: 10, downBearing: 180 }; // slopes down to the south
  assert.ok(roofTopAt(d, [0, -6]) > roofTopAt(d, [0, 6]), "north edge is higher");
  assert.ok(Math.abs(roofTopAt(d, [0, 6]) - 9) < 1e-9, "south (low) edge at wall height");
});

test("v1 designs are migrated", () => {
  const v1 = { version: 1, site: { lat: 1, lng: 2 }, building: { outline: [[-5, -6], [5, -6], [5, 6], [-5, 6]], floors: 2, floorHeight: 3, parapet: 1 }, obstacles: [], array: sample().array, inverter: null };
  const v2 = migrateDesign(v1);
  assert.equal(v2.version, 2);
  assert.ok(designStats(v2, {}).panels > 0);
  assert.equal(wpFromName("Solar Panel 615Wp#3 Solar_Panel_615Wp#3"), 615);
  assert.equal(wpFromName("WAAREE_550W_Module"), 550);
  assert.equal(wpFromName("Panel_frame"), null);
});

test("survey outline: rectangle sides, walk, edit a side", async () => {
  const { rectangle, edgesOf, walk, closingGap, setEdgeLength } = await import("@/lib/design/outline");
  const r = rectangle(10, 12);
  const e = edgesOf(r);
  assert.deepEqual(e.map((x) => Math.round(x.side)), [0, 90, 180, 270]); // north, east, south, west sides
  assert.deepEqual(e.map((x) => Math.round(x.length)), [10, 12, 10, 12]);
  const w = walk([0, 0], [{ bearing: 90, length: 10 }, { bearing: 180, length: 12 }, { bearing: 270, length: 10 }, { bearing: 0, length: 12 }]);
  assert.ok(closingGap(w) < 1e-9);
  const longer = setEdgeLength(r, 0, 11);
  assert.ok(Math.abs(edgesOf(longer)[0].length - 11) < 1e-9);
  assert.ok(Math.abs(edgesOf(longer)[1].length - 12) < 1e-9, "next side keeps its length");
});

test("rectangle stays a rectangle when a side changes", async () => {
  const { rectangle, edgesOf, setSideLength, isRectangle } = await import("@/lib/design/outline");
  const r = setSideLength(rectangle(12.19, 9.14), 0, 13.72);
  assert.ok(isRectangle(r));
  const e = edgesOf(r).map((x) => Math.round(x.length * 100) / 100);
  assert.deepEqual(e, [13.72, 9.14, 13.72, 9.14]);
});

test("shade heat map: the roof just north of a tall tree loses sun, the far side does not", async () => {
  const { buildHeatMap, heatAt, shadeOnPanels } = await import("@/lib/scene/heatmap");
  const { standAt } = await import("@/lib/design/layout");
  const d = sample(); // roof x -5..5, z -6..6 (z = south), 9 m high
  d.obstacles.push({ ...OBSTACLE_PRESETS.tree, id: "t", species: "aam", x: 0, z: 10, w: 10, d: 10, h: 22, onRoof: false });
  const h = await buildHeatMap({
    roots: [buildDesignScene({ ...d, blocks: [] }, {})], bounds: { x0: -5, z0: -6, x1: 5, z1: 6 },
    inside: (p) => pointInPolygon(p, d.building.outline), surface: (p) => standAt(d, p), at: 0.5, lat: 22.6, lng: 88.4,
  });
  assert.ok(h);
  const south = heatAt(h!, [0, 5.5]), north = heatAt(h!, [0, -5.5]);
  assert.ok(south.loss > north.loss + 0.1, `south edge ${south.loss} vs north edge ${north.loss}`);
  assert.equal(south.cause, "Tree");
  assert.ok(Number.isNaN(heatAt(h!, [20, 0]).loss), "off the roof");
  const s = shadeOnPanels(h!, [{ key: "a", p: [0, 5.5] }, { key: "b", p: [0, -5.5] }]);
  assert.deepEqual(s.bad, ["a"]);
});

test("structures stand on a block used as the building when no roof outline is drawn", async () => {
  const { standAt } = await import("@/lib/design/layout");
  const d = newDesign(22.6, 88.4, 615);
  d.sketch = { lines: [], solids: [{ id: "b", name: "Block", outline: [[0, 0], [10, 0], [10, 8], [0, 8]], holes: [], h: 11, onRoof: false }] };
  assert.equal(standAt(d, [5, 4]), 11);
  const p = newParamBlock(d.array, 5, 4);
  d.blocks.push(p);
  const scene = buildDesignScene(d, {});
  const panels = detectPanels(scene);
  assert.ok(panels.length > 0);
  for (const q of panels) assert.ok(q.samples[1] > 11, "panel above the block top");
});

test("every West Bengal tree kind builds a solid tree of about its height", async () => {
  const THREE = await import("three");
  const { TREE_SPECIES } = await import("@/lib/design/trees");
  const { buildTree } = await import("@/lib/design/tree3d");
  for (const s of TREE_SPECIES) {
    const g = buildTree(s.key, s.w, s.w, s.h, s);
    const box = new THREE.Box3().setFromObject(g);
    const ht = box.max.y - box.min.y;
    assert.ok(ht > s.h * 0.75 && ht < s.h * 1.35, `${s.key}: ${ht.toFixed(2)} m for ${s.h} m`);
  }
});

test("a structure can't go into an obstruction, a drawn block or another structure", () => {
  const d = sample();
  const b = newParamBlock(d.array, -2, 0, 1, 2);
  b.height = 0.15; // flush on the roof: nothing can go under it
  d.blocks = [b];
  assert.deepEqual(blockProblems(d, b, {}), []);
  d.obstacles.push({ ...OBSTACLE_PRESETS.tank, id: "t", x: -2, z: 0 });
  const p = blockProblems(d, b, {});
  assert.equal(p[0].text, "Runs into the water tank");
  assert.match(p[0].alert, /can't go into it\. Go round it/);
  d.obstacles = [];
  // another structure on the same roof, overlapping
  const c = newParamBlock(d.array, -1.5, 0, 1, 2);
  d.blocks.push(c);
  assert.ok(blockIssues(d, c, {}).includes("Runs into another structure"));
  d.blocks = [b];
  // a block drawn on the roof and pulled up through it
  d.sketch = { lines: [], solids: [{ id: "w", name: "Wall / block", outline: [[-3, -0.5], [-1, -0.5], [-1, 0.5], [-3, 0.5]], holes: [], h: 0.4, onRoof: true }] };
  assert.ok(blockIssues(d, b, {}).includes("Runs into a wall or block"));
  // a structure standing on top of a tall block is not "in" it
  d.sketch.solids = [{ id: "m", name: "Mumty", outline: [[-4, -3], [0, -3], [0, 3], [-4, 3]], holes: [], h: 2.5, onRoof: true }];
  assert.deepEqual(blockIssues(d, b, {}), []);
  // on the ground, a tree on the ground is in the way; a tank on the roof is not
  d.sketch.solids = [];
  b.x = 20;
  d.obstacles = [{ ...OBSTACLE_PRESETS.tank, id: "t2", x: 0, z: 0 }, { ...OBSTACLE_PRESETS.tree, id: "tr", x: 20, z: 0, onRoof: false }];
  assert.deepEqual(blockIssues(d, b, {}).filter((x) => x.startsWith("Runs into")), ["Runs into the tree"]);
});

test("single modules of a library structure can be taken out: 8 becomes 7", () => {
  const mods = Array.from({ length: 8 }, (_, i) => ({ x: (i % 4) * 1.2 - 1.8, z: i < 4 ? -1.1 : 1.1, w: 1.1, d: 2.2 }));
  const t = { id: "t8", name: "8P", wp: 550, panelCount: 8, w: 4.8, d: 4.4, h: 2, cx: 0, cz: 0, minY: 0, modules: mods, panelPaths: mods.map((_, i) => `0.${i}`) };
  const d = sample();
  const b: LibraryBlock = { id: "L", kind: "library", templateId: "t8", x: 0, z: 0, rot: 0, repeat: 1 };
  d.blocks = [b];
  assert.equal(blockStats(b, { t8: t }).panels, 8);
  b.removed = ["0:3"];
  assert.equal(blockStats(b, { t8: t }).panels, 7);
  assert.equal(libraryModuleList(b, t).filter((m) => m.removed).length, 1);
  b.repeat = 2;
  assert.equal(blockStats(b, { t8: t }).panels, 15);
  // a model whose modules have no node paths can't lose single modules
  assert.equal(blockStats(b, { t8: { ...t, panelPaths: [] } }).panels, 16);
});

test("a parapet ring drawn with its hole the same way round still shows its inside walls", () => {
  for (const same of [true, false]) {
    const d = newDesign(22.6, 88.4, 615);
    const hole: [number, number][] = [[-4.77, -3.77], [4.77, -3.77], [4.77, 3.77], [-4.77, 3.77]];
    d.sketch = { lines: [], solids: [{ id: "r", name: "Parapet", outline: [[-5, -4], [5, -4], [5, 4], [-5, 4]], holes: [same ? hole : [...hole].reverse()], h: 1, onRoof: false }] };
    const scene = buildDesignScene(d);
    const mesh = scene.getObjectByName("Parapet") as THREE.Mesh;
    (mesh.material as THREE.Material).side = THREE.FrontSide; // only faces turned towards the eye count
    // from the middle of the roof, every inside wall is seen (not culled)
    for (const dir of [[0, -1], [0, 1], [1, 0], [-1, 0]]) {
      const hit = new THREE.Raycaster(new THREE.Vector3(0, 0.5, 0), new THREE.Vector3(dir[0], 0, dir[1])).intersectObject(mesh)[0];
      assert.ok(hit && hit.face!.normal.clone().transformDirection(mesh.matrixWorld).dot(new THREE.Vector3(dir[0], 0, dir[1])) < 0, `inside wall towards ${dir} (${same ? "same" : "opposite"} winding)`);
    }
  }
});

test("a raised structure may go over a water tank when no leg stands on it and the panels clear its top", () => {
  const d = sample();
  const b = newParamBlock(d.array, 0, 0, 2, 4); // 2 rows × 4, raised
  b.height = 2;
  d.blocks = [b];
  // a 1.2 m tank under the middle, clear of the legs: allowed
  const legs = paramLegs(b);
  assert.ok(legs.length > 0);
  const free = (x: number, z: number) => legs.every(({ p }) => Math.hypot(p[0] - x, p[1] - z) > 0.6 + 0.2);
  let spot: [number, number] | null = null;
  for (let x = -2; x <= 2 && !spot; x += 0.05) for (let z = -2; z <= 2 && !spot; z += 0.05) if (free(x, z)) spot = [x, z];
  assert.ok(spot, "there is room between the legs");
  d.obstacles = [{ ...OBSTACLE_PRESETS.tank, id: "t", x: spot![0], z: spot![1] }];
  assert.deepEqual(blockIssues(d, b, {}), []);
  // too low: the panels would hit the tank
  b.height = 1.3;
  assert.ok(blockIssues(d, b, {}).includes("Too low to go over the water tank"));
  // the height it needs is said in the design's own unit
  const needs = (units: "ft" | "m" | "mm") => blockProblems({ ...d, units }, b, {})[0].alert;
  assert.match(needs("mm"), /at least \d+ mm up \(now \d+ mm\)/);
  assert.match(needs("ft"), /at least \d+′ [\d½]+″ up/);
  assert.match(needs("m"), /at least \d+\.\d\d m up/);
  b.height = 2;
  // a leg on the tank: refused
  d.obstacles = [{ ...OBSTACLE_PRESETS.tank, id: "t", x: legs[0].p[0], z: legs[0].p[1] }];
  const pr = blockProblems(d, b, {});
  assert.equal(pr[0].text, "A leg stands on the water tank");
  assert.match(pr[0].alert, /legs can't/);
  // 3D legs stand where the plan says
  const scene = buildDesignScene(d);
  const legMeshes: THREE.Object3D[] = [];
  scene.traverse((o) => { if (o.name === "Leg") legMeshes.push(o); });
  assert.equal(legMeshes.length, legs.length);
});

test("a building drawn as two blocks side by side carries one structure across the joint", () => {
  const d = newDesign(22.5, 88.3, 540);
  d.building.outline = []; // no roof outline: the blocks are the building
  d.sketch = { lines: [], solids: [
    { id: "a", name: "Room 1", outline: [[0, 0], [4, 0], [4, 9], [0, 9]], holes: [], h: 3.02, onRoof: false },
    { id: "b", name: "Room 2", outline: [[4, 0], [8, 0], [8, 9], [4, 9]], holes: [], h: 3.02, onRoof: false },
  ] };
  const b = newParamBlock(d.array, 4, 4.5, 2, 5); // wider than one room, across the joint
  d.blocks = [b];
  assert.equal(standingIssue(d, blockCorners(b, {})), null);
  assert.deepEqual(blockProblems(d, b, {}), []);
  // a room at another height is another surface: across that joint it hangs over an edge
  d.sketch.solids[1].h = 4;
  assert.equal(standingIssue(d, blockCorners(b, {})), "Hangs over the edge of a roof or block");
  // two blocks of the same height with a gap between them are not one surface either
  d.sketch.solids[1] = { ...d.sketch.solids[1], h: 3.02, outline: [[4.6, 0], [8, 0], [8, 9], [4.6, 9]] };
  assert.ok(standingIssue(d, blockCorners(b, {}))?.startsWith("Hangs over"));
});

test("tin-shed roof with no roof outline slopes the blocks pulled up from the ground", () => {
  const d = newDesign(22.5, 88.3, 540);
  d.building.outline = [];
  d.sketch = { lines: [], solids: [
    { id: "a", name: "Room 1", outline: [[0, 0], [4, 0], [4, 9], [0, 9]], holes: [], h: 3, onRoof: false },
    { id: "b", name: "Room 2", outline: [[4, 0], [8, 0], [8, 9], [4, 9]], holes: [], h: 3, onRoof: false },
  ] };
  assert.equal(shedOf(d), null); // flat roof: flat tops
  assert.equal(standAt(d, [6, 4]), 3);
  d.building.roof = { type: "mono", slopeDeg: 10, downBearing: 180 }; // slopes down to the south (+z)
  const sh = shedOf(d);
  assert.ok(sh && sh.ids.has("a") && sh.ids.has("b"));
  const rise = Math.tan((10 * Math.PI) / 180);
  // the south (low) edge stays at the block height; the roof rises northwards, one slope across both rooms
  assert.ok(Math.abs(standAt(d, [2, 8.9]) - (3 + 0.1 * rise)) < 1e-6, `low ${standAt(d, [2, 8.9])}`);
  assert.ok(Math.abs(standAt(d, [2, 0.1]) - (3 + 8.9 * rise)) < 1e-6, `high ${standAt(d, [2, 0.1])}`);
  assert.ok(Math.abs(standAt(d, [6, 4.5]) - standAt(d, [2, 4.5])) < 1e-6);
  // the 3D has a sloped top on each room (and no flat box)
  const scene = buildDesignScene(d);
  const tops = scene.children.filter((o) => o.userData.solidId);
  assert.equal(tops.length, 2);
  const box = new THREE.Box3().setFromObject(tops[0]);
  assert.ok(Math.abs(box.max.y - (3 + 9 * rise)) < 0.01, `top ${box.max.y}`);
  // a structure across both rooms on the slope is fine
  const b = newParamBlock(d.array, 4, 4.5, 2, 5);
  d.blocks = [b];
  assert.deepEqual(blockProblems(d, b, {}), []);
  // with a roof outline drawn, the slope goes on that roof, not on the blocks
  d.building.outline = [[20, 0], [30, 0], [30, 8], [20, 8]];
  assert.equal(shedOf(d), null);
});

test("a roof in two parts sloping different ways (gable): each part its own slope, nothing straddles the ridge", () => {
  const d = newDesign(22.5, 88.3, 540);
  d.building.outline = [];
  d.sketch = { lines: [], solids: [
    { id: "w", name: "West half", outline: [[0, 0], [4, 0], [4, 9], [0, 9]], holes: [], h: 3, onRoof: false, roof: { slopeDeg: 10, downBearing: 270 } },
    { id: "e", name: "East half", outline: [[4, 0], [8, 0], [8, 9], [4, 9]], holes: [], h: 3, onRoof: false, roof: { slopeDeg: 10, downBearing: 90 } },
  ] };
  const t = Math.tan((10 * Math.PI) / 180);
  // low at the outer walls, the ridge in the middle at the same height on both sides
  assert.ok(Math.abs(standAt(d, [0.1, 4]) - (3 + 0.1 * t)) < 1e-6);
  assert.ok(Math.abs(standAt(d, [7.9, 4]) - (3 + 0.1 * t)) < 1e-6);
  assert.ok(Math.abs(standAt(d, [3.99, 4]) - standAt(d, [4.01, 4])) < 0.01);
  // a structure across the ridge stands on two roofs: refused; on one side: fine
  const across = newParamBlock(d.array, 4, 4.5, 1, 3);
  assert.equal(standingIssue(d, blockCorners(across, {})), "Hangs over the edge of a roof or block");
  const east = newParamBlock(d.array, 6, 4.5, 1, 1);
  assert.equal(standingIssue(d, blockCorners(east, {})), null);
  // the 3D: two sloped tops, the ridge up in the middle
  const tops = buildDesignScene(d).children.filter((o) => o.userData.solidId);
  assert.equal(tops.length, 2);
  for (const o of tops) assert.ok(Math.abs(new THREE.Box3().setFromObject(o).max.y - (3 + 4 * t)) < 0.01);
  // a part set back to flat
  d.sketch.solids[1].roof = { slopeDeg: 0, downBearing: 0 };
  assert.equal(standAt(d, [6, 4]), 3);
});

test("a roof outline cut in two by a line: each part can carry its own slope on the roof", () => {
  const d = newDesign(22.5, 88.3, 540);
  d.building.outline = [[0, 0], [10, 0], [10, 8], [0, 8]];
  const top = d.building.floors * d.building.floorHeight;
  d.sketch = { lines: [], solids: [
    { id: "n", name: "Roof part", outline: [[0, 0], [10, 0], [10, 4], [0, 4]], holes: [], h: 0.05, onRoof: true, roof: { slopeDeg: 10, downBearing: 0 } },
    { id: "s", name: "Roof part", outline: [[0, 4], [10, 4], [10, 8], [0, 8]], holes: [], h: 0.05, onRoof: true, roof: { slopeDeg: 10, downBearing: 270 } },
  ] };
  const t = Math.tan((10 * Math.PI) / 180);
  assert.ok(Math.abs(standAt(d, [5, 0.1]) - (top + 0.05 + 0.1 * t)) < 1e-6); // north part: low at the north edge
  assert.ok(Math.abs(standAt(d, [0.1, 6]) - (top + 0.05 + 0.1 * t)) < 1e-6); // south part: low at the west edge
  assert.ok(standAt(d, [9.9, 6]) > top + 1.5);
});

test("on an uploaded model with no roof outline, a tank stands on the model's roof and off it on the ground", async () => {
  const { setBaseSurface, baseKey } = await import("@/lib/design/base-surface");
  const { surfaceProbe } = await import("@/lib/design/base");
  const d = newDesign(22.6, 88.4, 615);
  d.base = { versionId: "v1", northOffsetDeg: 0, hidden: [] } as unknown as NonNullable<typeof d.base>;
  // a 10 m × 8 m house, 7.4 m high, as a SketchUp model would come in
  const g = new THREE.Group();
  const house = new THREE.Mesh(new THREE.BoxGeometry(10, 7.4, 8), new THREE.MeshBasicMaterial());
  house.position.set(0, 3.7, 0);
  g.add(house);
  assert.equal(standAt(d, [0, 0]), 6); // not loaded yet: the old guess (floors × floor height)
  setBaseSurface({ key: baseKey(d.base!), at: surfaceProbe(g) });
  try {
    assert.ok(Math.abs(standAt(d, [1, 1]) - 7.4) < 0.01); // on the model's roof, not buried in it
    assert.equal(standAt(d, [20, 0]), 0); // off the model: on the ground
    const other = { ...d, base: { ...d.base!, versionId: "v2" } };
    assert.equal(standAt(other, [1, 1]), 6); // another model's surface is never used
  } finally { setBaseSurface(null); }
});
