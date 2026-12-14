import { test } from "node:test";
import assert from "node:assert/strict";
import { newDesign } from "@/lib/design/types";
import { autoLayout, blocksOnLevel, rowGapFor, slopeAt, type AutoOptions } from "@/lib/design/autolayout";
import { blockProblems, designStats, paramPanels } from "@/lib/design/layout";

const opts = (o: Partial<AutoOptions> = {}): AutoOptions => ({
  wp: 550, panelL: 2.278, panelW: 1.134, orientation: "best", flush: false, tilt: 15, facing: 180, height: 1.5,
  setback: 0.6, colGap: 0.02, shadeLimit: 0.1, targetKw: 0, ...o,
});

test("row gap: no row shades the next from 9 to 3 on 21 December; flush needs none", () => {
  const g = rowGapFor(22.57, 88.36, 15, 2.278, 180);
  // a 15° portrait panel stands 0.59 m tall at the back; the low winter sun throws that about 0.9–1.4 m
  assert.ok(g > 0.7 && g < 1.6, `gap ${g}`);
  assert.ok(rowGapFor(22.57, 88.36, 25, 2.278, 180) > g); // steeper → further apart
  assert.equal(rowGapFor(22.57, 88.36, 0, 2.278, 180), 0.05);
});

test("auto layout fills a flat roof inside the setback, off obstructions, as valid structures", () => {
  const d = newDesign(22.57, 88.36, 550);
  d.building.outline = [[0, 0], [12, 0], [12, 9], [0, 9]];
  d.obstacles = [{ id: "t", kind: "tank", name: "Water tank", x: 6, z: 4.5, w: 1.2, d: 1.2, h: 1.4, rot: 0, onRoof: true }];
  const r = autoLayout(d, [3, 3], opts());
  assert.ok(!("error" in r));
  assert.ok(r.panels >= 12, `panels ${r.panels}`);
  assert.equal(r.kw, (r.panels * 550) / 1000);
  d.blocks = r.blocks;
  for (const b of r.blocks) {
    assert.deepEqual(blockProblems(d, b, {}), [], `block ${b.id}`);
    for (const p of paramPanels(b)) for (const [x, z] of p.corners) assert.ok(x >= 0.59 && x <= 11.41 && z >= 0.59 && z <= 8.41, `${x},${z}`);
  }
  assert.equal(designStats(d, {}).panels, r.panels);
  // a capacity asked for: no more than that
  const small = autoLayout(d, [3, 3], opts({ targetKw: 3.3 }));
  assert.ok(!("error" in small) && small.panels === 6);
  // the ground is not a roof
  assert.ok("error" in autoLayout(d, [30, 30], opts()));
  assert.deepEqual(blocksOnLevel(d, "roof").sort(), r.blocks.map((b) => b.id).sort());
});

test("shaded spots are left out", () => {
  const d = newDesign(22.57, 88.36, 550);
  d.building.outline = [[0, 0], [12, 0], [12, 9], [0, 9]];
  const all = autoLayout(d, [3, 3], opts());
  const half = autoLayout(d, [3, 3], opts(), (p) => (p[0] < 6 ? 0.4 : 0.02)); // the west half in heavy shade
  assert.ok(!("error" in all) && !("error" in half));
  assert.ok(half.panels < all.panels && half.shaded > 0);
  for (const b of half.blocks) for (const p of paramPanels(b)) assert.ok(p.center[0] > 6);
});

test("tin shed: flush panels follow the slope and the way it faces; works on a building drawn as blocks", () => {
  const d = newDesign(22.57, 88.36, 550);
  d.building.outline = [];
  d.building.roof = { type: "mono", slopeDeg: 10, downBearing: 90 };
  d.sketch = { lines: [], solids: [
    { id: "a", name: "Room 1", outline: [[0, 0], [4, 0], [4, 9], [0, 9]], holes: [], h: 3.02, onRoof: false },
    { id: "b", name: "Room 2", outline: [[4, 0], [8, 0], [8, 9], [4, 9]], holes: [], h: 3.02, onRoof: false },
  ] };
  assert.deepEqual(slopeAt(d, [2, 2]), { slopeDeg: 10, downBearing: 90 });
  const r = autoLayout(d, [2, 2], opts({ flush: true }));
  assert.ok(!("error" in r));
  assert.equal(r.tilt, 10);
  assert.equal(r.facing, 90);
  assert.ok(r.panels >= 12, `panels ${r.panels}`);
  d.blocks = r.blocks;
  for (const b of r.blocks) { assert.equal(b.height, 0.12); assert.deepEqual(blockProblems(d, b, {}), []); }
  // a raised structure on the same shed is allowed too, facing where asked
  const raised = autoLayout(d, [2, 2], opts({ flush: false, facing: 180 }));
  assert.ok(!("error" in raised) && raised.facing === 180 && raised.tilt === 15);
});

test("gable roof: the auto layout lays flush panels on each side the way that side slopes", () => {
  const d = newDesign(22.57, 88.36, 550);
  d.building.outline = [];
  d.sketch = { lines: [], solids: [
    { id: "w", name: "West half", outline: [[0, 0], [5, 0], [5, 9], [0, 9]], holes: [], h: 3, onRoof: false, roof: { slopeDeg: 12, downBearing: 270 } },
    { id: "e", name: "East half", outline: [[5, 0], [10, 0], [10, 9], [5, 9]], holes: [], h: 3, onRoof: false, roof: { slopeDeg: 12, downBearing: 90 } },
  ] };
  const e = autoLayout(d, [7, 4], opts({ flush: true }));
  const w = autoLayout(d, [2, 4], opts({ flush: true }));
  assert.ok(!("error" in e) && !("error" in w));
  assert.equal(e.facing, 90); assert.equal(w.facing, 270);
  assert.equal(e.tilt, 12);
  d.blocks = [...e.blocks, ...w.blocks];
  for (const b of d.blocks) assert.deepEqual(blockProblems(d, b, {}), []);
  for (const b of e.blocks) for (const p of paramPanels(b)) assert.ok(p.center[0] > 5);
});
