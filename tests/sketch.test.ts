import test from "node:test";
import assert from "node:assert/strict";
import { addLine, addLoop, copyCorners, deleteShape, faces, faceAt, faceKey, lineAt, moveCorners, offsetPolygon, pushPull, rectLoop, rotateAbout, hitsSolid, signedArea, type Sketch, type SketchLine } from "@/lib/design/sketch";
import { parseLen, fmtLen } from "@/lib/design/units";

test("units: typed unit wins, bare numbers follow the design's units", () => {
  assert.equal(parseLen("5", "m"), 5);
  assert.equal(parseLen("5500", "mm"), 5.5);
  assert.equal(parseLen("5.5m", "mm"), 5.5);
  assert.equal(parseLen("230mm", "ft"), 0.23);
  assert.ok(Math.abs(parseLen("10'", "m")! - 3.048) < 1e-9);
  assert.ok(Math.abs(parseLen("10", "ft")! - 3.048) < 1e-9);
  assert.equal(parseLen("55cm", "m"), 0.55);
  assert.equal(fmtLen(5.5, "mm"), "5500 mm");
});

test("a rectangle of lines makes one face; a line across splits it in two", () => {
  let L: SketchLine[] = addLoop([], rectLoop([0, 0], [10, 6]));
  assert.equal(L.length, 4);
  let f = faces(L);
  assert.equal(f.length, 1);
  assert.ok(Math.abs(f[0].area - 60) < 1e-6);
  L = addLine(L, [4, -1], [4, 7]); // crosses both long sides and sticks out
  f = faces(L);
  assert.equal(f.length, 2);
  assert.deepEqual(f.map((x) => Math.round(x.area)).sort((a, b) => a - b), [24, 36]);
  assert.equal(faceAt(f, [1, 1])!.area, 24);
});

test("lines drawn one by one (SketchUp style) close into a face; T-junction splits", () => {
  let L: SketchLine[] = [];
  const P: [number, number][] = [[0, 0], [5, 0], [5, 5], [0, 5], [0, 0]];
  for (let i = 0; i < 4; i++) L = addLine(L, P[i], P[i + 1]);
  L = addLine(L, [2.5, 0], [2.5, 5]); // from a mid-point to a mid-point
  assert.equal(faces(L).length, 2);
  assert.equal(addLine(L, [0, 0], [5, 0]).length, L.length, "drawing over an existing line adds nothing");
});

test("offset inward makes a ring: parapet face with the roof as a hole", () => {
  const outer = rectLoop([0, 0], [10, 8]);
  const inner = offsetPolygon(outer, 0.23)!;
  assert.ok(inner);
  assert.ok(Math.abs(Math.abs(signedArea(inner)) - (10 - 0.46) * (8 - 0.46)) < 1e-3);
  const L = addLoop(addLoop([], outer), inner);
  const f = faces(L);
  assert.equal(f.length, 2);
  const ring = faceAt(f, [0.1, 4])!;
  assert.equal(ring.holes.length, 1, "the ring has the inner roof as a hole");
  assert.ok(Math.abs(ring.area - (80 - 9.54 * 7.54)) < 1e-2);
  const roof = faceAt(f, [5, 4])!;
  assert.equal(roof.holes.length, 0);
  // push the ring up 1 m: a parapet; a structure inside the ring does not hit it
  const solids = pushPull([], ring, 1, true, "Parapet");
  assert.equal(solids.length, 1);
  assert.equal(hitsSolid([[2, 2], [4, 2], [4, 4], [2, 4]], solids[0]), false);
  assert.equal(hitsSolid([[-0.5, 2], [1, 2], [1, 4], [-0.5, 4]], solids[0]), true);
  // pulling the same face again changes its height; to 0 removes it
  assert.equal(pushPull(solids, ring, 1.2, true)[0].h, 1.2);
  assert.equal(pushPull(solids, ring, 0, true).length, 0);
  assert.equal(offsetPolygon(outer, 5), null, "too large an offset");
});

test("offset outward, rotate a line about its end, rotate and move a face with its block", () => {
  const sq = rectLoop([0, 0], [4, 4]);
  const out = offsetPolygon(sq, -0.5)!;
  assert.ok(Math.abs(Math.abs(signedArea(out)) - 25) < 1e-6, "5 × 5 outside the 4 × 4 square");
  // one line, its east end grabbed and turned 45° about the west end
  let s: Sketch = { lines: addLine([], [0, 0], [10, 0]), solids: [] };
  s = moveCorners(s, [[10, 0]], (p) => rotateAbout(p, [0, 0], 45));
  assert.equal(s.lines.length, 1);
  const end = s.lines[0].a[0] === 0 && s.lines[0].a[1] === 0 ? s.lines[0].b : s.lines[0].a;
  assert.ok(Math.abs(end[0] - 7.071) < 0.002 && Math.abs(end[1] - 7.071) < 0.002, `${end}`);
  assert.ok(lineAt(s.lines, [3.5, 3.5], 0.1));
  // a pulled square turned 90° about its corner, then moved 2 m east: the block goes with it
  let k: Sketch = { lines: addLoop([], sq), solids: [] };
  const f = faces(k.lines)[0];
  k.solids = pushPull(k.solids, f, 1.5, true);
  k = moveCorners(k, sq, (p) => rotateAbout(p, [0, 0], 90));
  const f2 = faces(k.lines)[0];
  assert.equal(faceKey(k.solids[0].outline), f2.key, "the block follows the face");
  assert.ok(f2.outline.every((p) => p[0] <= 1e-3 && p[1] >= -1e-3), "now west of the pivot");
  const corners = f2.outline;
  k = moveCorners(k, corners, (p) => [p[0] + 2, p[1]]);
  assert.equal(faceKey(k.solids[0].outline), faces(k.lines)[0].key);
  assert.equal(k.solids[0].h, 1.5);
});

test("draw on the ground, pull, draw on top, pull again: blocks stack", async () => {
  const { newDesign } = await import("@/lib/design/types");
  const { faceStand, solidBottom } = await import("@/lib/design/layout");
  const d = newDesign(22.57, 88.36, 550);
  d.building.outline = []; // nothing drawn as the roof: faces stand on the ground
  d.sketch = { lines: addLoop([], rectLoop([0, 0], [10, 6])), solids: [] };
  const f0 = faces(d.sketch.lines)[0];
  assert.deepEqual(faceStand(d, f0), { onRoof: false, y: 0 });
  d.sketch.solids = pushPull(d.sketch.solids, f0, 3, false);
  assert.equal(solidBottom(d, d.sketch.solids[0]), 0, "on the ground, not on a first floor");
  // a smaller rectangle on top of it
  d.sketch.lines = addLoop(d.sketch.lines, rectLoop([2, 2], [5, 4]));
  const top = faces(d.sketch.lines).find((f) => !f.holes.length && f.area < 10)!;
  const st = faceStand(d, top);
  assert.equal(st.y, 3); assert.equal(st.base, 3);
  d.sketch.solids = pushPull(d.sketch.solids, top, 2.5, st.onRoof, "Room", st.base);
  const room = d.sketch.solids.find((s) => s.name === "Room")!;
  assert.equal(solidBottom(d, room), 3);
  // and once more on top of that
  d.sketch.lines = addLoop(d.sketch.lines, rectLoop([3, 2.5], [4, 3.5]));
  const tank = faces(d.sketch.lines).find((f) => !f.holes.length && f.area < 1.5)!;
  assert.equal(faceStand(d, tank).y, 5.5);
  // re-pulling a block keeps where it stands
  assert.equal(faceStand(d, top).y, 3);
});

test("copy a pulled square (Move + Ctrl) and make an array of 3", () => {
  const sq = rectLoop([0, 0], [2, 2]);
  let k: Sketch = { lines: addLoop([], sq), solids: [] };
  k.solids = pushPull(k.solids, faces(k.lines)[0], 1, true);
  const step = (n: number) => (p: [number, number]): [number, number] => [p[0] + 3 * n, p[1]];
  for (const n of [1, 2]) k = copyCorners(k, sq, step(n));
  assert.equal(k.lines.length, 12, "three separate squares");
  assert.equal(k.solids.length, 3, "each with its block");
  assert.equal(new Set(k.solids.map((s) => s.id)).size, 3);
  assert.deepEqual(k.solids[2].outline.map((p) => p[0]).sort((a, b) => a - b), [6, 6, 8, 8]);
});

test("Select + Delete: a block and its own edges go, a shared edge stays", () => {
  // two squares side by side sharing the edge x = 4
  let lines: SketchLine[] = addLoop([], rectLoop([0, 0], [4, 4]));
  lines = addLoop(lines, rectLoop([4, 0], [8, 4]));
  const fs = faces(lines);
  assert.equal(fs.length, 2);
  const a = faceAt(fs, [2, 2])!;
  const s: Sketch = { lines, solids: pushPull([], a, 3, false) };
  const out = deleteShape(s, s.solids[0]);
  assert.equal(out.solids.length, 0);
  assert.equal(faces(out.lines).length, 1, "the other square is still a face");
  assert.ok(out.lines.some((l) => l.a[0] === 4 && l.b[0] === 4), "the shared edge stays");
  assert.ok(!out.lines.some((l) => l.a[0] === 0 && l.b[0] === 0), "the left edge is gone");
});

test("rotate a whole drawn shape: a face clicked inside a bigger shape takes all of it", async () => {
  const { connectedShape } = await import("@/lib/design/sketch");
  // a 6 × 6 room with a narrow 1 × 4 part under its right side (they share part of the room's bottom edge)
  let lines: SketchLine[] = [];
  lines = addLoop(lines, rectLoop([0, 0], [6, 6]));
  lines = addLoop(lines, rectLoop([5, 6], [6, 10]));
  // a separate shed elsewhere stays where it is
  lines = addLoop(lines, rectLoop([20, 0], [22, 2]));
  const fs = faces(lines);
  const narrow = faceAt(fs, [5.5, 8])!;
  const own = [...narrow.outline, ...narrow.holes.flat()];
  const all = connectedShape(lines, own);
  assert.equal(all.lineIds.length, lines.length - 4, "the whole room + narrow part, not the shed");
  const s: Sketch = { lines, solids: [] } as unknown as Sketch;
  const turned = moveCorners(s, all.corners, (p) => rotateAbout(p, [6, 10], -45));
  // every line of the shape keeps its length (it turned as one piece; nothing stretched)
  const len = (l: SketchLine) => Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]);
  const before = lines.map(len).sort((a, b) => a - b), after = turned.lines.map(len).sort((a, b) => a - b);
  assert.equal(after.length, before.length);
  after.forEach((v, i) => assert.ok(Math.abs(v - before[i]) < 0.01, `line ${i}: ${before[i]} → ${v}`));
  // only the narrow face's corners: its neighbours stretch (the old behaviour)
  const part = moveCorners(s, own, (p) => rotateAbout(p, [6, 10], -45)).lines.map(len).sort((a, b) => a - b);
  assert.ok(part.some((v, i) => Math.abs(v - before[i]) > 0.1), "face only: some lines stretch");
});
