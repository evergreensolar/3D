import { test } from "node:test";
import assert from "node:assert/strict";
import { newDesign, type Design } from "@/lib/design/types";
import { followMe, paintTarget, parseScale, scaleTarget } from "@/lib/design/tools3";
import { angleAt, arcPoints, polygonLoop, protractorPoint, rotRectLoop } from "@/lib/design/sketch";

const box = (): Design => {
  const d = newDesign(22.57, 88.36, 550);
  d.building.outline = [[0, 0], [10, 0], [10, 8], [0, 8]];
  d.sketch = { lines: [], solids: [{ id: "s1", name: "Mumty", outline: [[1, 1], [3, 1], [3, 3], [1, 3]], holes: [], h: 2.5, onRoof: true }] };
  d.obstacles = [{ id: "o1", kind: "tank", name: "Water tank", x: 5, z: 5, w: 1.2, d: 1.2, h: 1.4, rot: 0, onRoof: true }];
  return d;
};

test("Paint bucket colours the roof, a block and an object; not a structure", () => {
  const d = box();
  assert.equal(paintTarget(d, { kind: "roof" }, "#6b8e23"), null);
  assert.equal(d.building.colors?.roof, "#6b8e23");
  assert.equal(paintTarget(d, { kind: "solid", id: "s1" }, "#b4613f"), null);
  assert.equal(d.sketch!.solids[0].color, "#b4613f");
  assert.equal(paintTarget(d, { kind: "obstacle", id: "o1" }, "#374151"), null);
  assert.equal(d.obstacles[0].color, "#374151");
  assert.ok(paintTarget(d, { kind: "struct", id: "x" }, "#374151"));
  assert.ok(paintTarget(d, { kind: "roof" }, "red; x"), "only #rrggbb colours");
});

test("Scale grows a block about its centre and keeps it in place; the roof too", () => {
  const d = box();
  assert.equal(scaleTarget(d, { kind: "solid", id: "s1" }, 2, 1), null);
  assert.deepEqual(d.sketch!.solids[0].outline, [[0, 0], [4, 0], [4, 4], [0, 4]]);
  assert.equal(d.sketch!.solids[0].h, 2.5);
  assert.equal(scaleTarget(d, { kind: "obstacle", id: "o1" }, 0.5), null);
  assert.deepEqual([d.obstacles[0].w, d.obstacles[0].h], [0.6, 0.7]);
  assert.equal(scaleTarget(d, { kind: "roof" }, 1.5, 1), null);
  assert.deepEqual(d.building.outline[0], [-2.5, -2]);
  assert.ok(scaleTarget(d, { kind: "struct", id: "b" }, 2));
  d.building.joined = true;
  assert.ok(scaleTarget(d, { kind: "roof" }, 2));
  assert.deepEqual(parseScale("1.5"), [1.5, 1.5]);
  assert.deepEqual(parseScale("2,1"), [2, 1]);
  assert.deepEqual(parseScale("80%"), [0.8, 0.8]);
  assert.equal(parseScale("-2"), null);
});

test("Follow Me runs a wall round the inside of the roof edge", () => {
  const d = box();
  assert.equal(followMe(d, { kind: "roof" }, 0.23, 1), null);
  const w = d.sketch!.solids.at(-1)!;
  assert.equal(w.h, 1);
  assert.equal(w.holes.length, 1);
  assert.deepEqual(w.holes[0].map((p) => p.map((v) => Math.round(v * 100) / 100)), [[0.23, 0.23], [9.77, 0.23], [9.77, 7.77], [0.23, 7.77]]);
  assert.ok(followMe(d, { kind: "roof" }, 20, 1), "wider than the roof");
  // on top of a block: stands on its top
  assert.equal(followMe(d, { kind: "solid", id: "s1" }, 0.1, 0.5), null);
  assert.equal(d.sketch!.solids.at(-1)!.base, d.sketch!.solids[0].h + 0 + (d.building.floors * d.building.floorHeight));
});

test("Polygon, arc, rotated rectangle and protractor geometry", () => {
  const hex = polygonLoop([0, 0], [1, 0], 2, 6);
  assert.equal(hex.length, 6);
  assert.deepEqual(hex[0], [2, 0]);
  const arc = arcPoints([0, 0], [4, 0], 2);
  assert.deepEqual(arc[0], [0, 0]);
  assert.deepEqual(arc.at(-1), [4, 0]);
  const mid = arc[Math.floor(arc.length / 2)];
  assert.ok(Math.abs(mid[0] - 2) < 0.05 && Math.abs(Math.abs(mid[1]) - 2) < 0.05);
  const rr = rotRectLoop([0, 0], [3, 4], 2);
  assert.equal(rr.length, 4);
  assert.ok(Math.abs(Math.hypot(rr[1][0] - rr[0][0], rr[1][1] - rr[0][1]) - 5) < 1e-3);
  const p = protractorPoint([0, 0], [1, 0], [0, 1], 30);
  assert.ok(Math.abs(angleAt([0, 0], [1, 0], p) - 30) < 0.01);
});
