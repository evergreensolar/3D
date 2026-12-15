import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addLeg, addLink, close, closure, cornerAngle, emptyRoof, estimatePanels, nearestEdges, nextDiagonal, nextUnmeasured,
  placeByDistances, points, setCornerAngle, setLegLength, solve, straighten, toSurvey, addObstacle, type Pt, type RoofSketch,
} from "@/lib/survey/roof-sketch";

const near = (a: number, b: number, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);
const nearPt = (p: Pt, q: Pt, tol = 0.01) => { near(p[0], q[0], tol); near(p[1], q[1], tol); };

function rect(w = 10.5, h = 6): RoofSketch {
  let s = emptyRoof();
  s = addLeg(s, 0, w); // up
  s = addLeg(s, 90, h); // right
  s = addLeg(s, 90, w); // right (down)
  return close(s);
}

test("roof sketch: a rectangle from three lengths and Close", () => {
  const s = rect();
  const p = points(s);
  nearPt(p[1], [0, 10.5]); nearPt(p[2], [6, 10.5]); nearPt(p[3], [6, 0]);
  const c = closure(s)!;
  near(c.computed, 6); near(c.area, 63); near(c.perimeter, 33);
  assert.equal(c.ok, null);
  assert.equal(closure(close({ ...s, closed: false }, 6.04))!.ok, true);
  assert.equal(closure(close({ ...s, closed: false }, 6.5))!.ok, false);
  assert.deepEqual(toSurvey(s).edges.map((e) => e.label), ["AB", "BC", "CD", "DA"]);
});

test("roof sketch: walking the fourth side back to A closes the shape with that length as measured", () => {
  let s = emptyRoof();
  for (const [t, l] of [[0, 8], [90, 5], [90, 8], [90, 5]] as const) s = addLeg(s, t, l);
  assert.equal(s.closed, true);
  assert.equal(s.legs.length, 3);
  assert.equal(s.closeLen, 5);
  assert.equal(closure(s)!.ok, true);
});

test("roof sketch: an L shape, and changing one length moves the rest", () => {
  let s = emptyRoof();
  for (const [t, l] of [[0, 10], [90, 4], [90, 5], [-90, 4], [90, 5]] as const) s = addLeg(s, t, l);
  s = close(s);
  near(closure(s)!.computed, 8);
  near(closure(s)!.area, 10 * 4 + 5 * 4);
  assert.equal(cornerAngle(s, 3), 90);
  s = setLegLength(s, 1, 5);
  nearPt(points(s)[5], [9, 0]);
  near(closure(s)!.computed, 9);
});

test("roof sketch: a corner that is not square", () => {
  let s = rect();
  s = setCornerAngle(s, 2, 95);
  assert.equal(cornerAngle(s, 2), 95);
  const c = closure(s)!;
  assert.ok(c.computed !== 6);
});

test("roof sketch: diagonals fix a shape drawn with wrong angles (triangles, no angles needed)", () => {
  // True roof: A(0,0) B(0,10) C(7,10.5) D(6,0) — nothing square. Drawn as a rectangle with the right side lengths.
  const T: Pt[] = [[0, 0], [0, 10], [7, 10.5], [6, 0]];
  const d = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let s = emptyRoof();
  s = addLeg(s, 0, d(T[0], T[1]));
  s = addLeg(s, 90, d(T[1], T[2]));
  s = addLeg(s, 90, d(T[2], T[3]));
  s = close(s, d(T[3], T[0]));
  assert.equal(closure(s)!.ok, false);
  assert.deepEqual(nextDiagonal(s), [0, 2]);
  s = addLink(s, 0, 2, "diagonal", d(T[0], T[2]));
  assert.equal(nextDiagonal(s), null);
  const r = solve(s);
  r.sketch.legs.forEach((_, i) => nearPt(points(r.sketch)[i + 1], T[i + 1], 0.02));
  assert.equal(closure(r.sketch)!.ok, true);
  assert.deepEqual(r.fixed, ["C", "D"]);
});

test("roof sketch: a diagonal that cannot fit is reported, not forced", () => {
  let s = rect();
  s = addLink(s, 0, 2, "diagonal", 50);
  const r = solve(s);
  assert.ok(r.failed.includes("AC"));
});

test("roof sketch: a wobbly finger rectangle comes out square with lengths still to measure", () => {
  const stroke: Pt[] = [];
  const jit = (i: number) => Math.sin(i * 1.7) * 0.08;
  for (let i = 0; i <= 20; i++) stroke.push([jit(i), i * 0.5]);            // up 10
  for (let i = 1; i <= 12; i++) stroke.push([i * 0.5, 10 + jit(i) + i * 0.02]); // right 6, drifting up
  for (let i = 1; i <= 20; i++) stroke.push([6 + jit(i), 10.24 - i * 0.5]);  // down
  for (let i = 1; i <= 11; i++) stroke.push([6 - i * 0.5, 0.3 + jit(i)]);   // back, stops short of A
  const s = straighten(stroke)!;
  assert.ok(s);
  assert.equal(s.closed, true);
  assert.equal(s.legs.length, 3);
  assert.deepEqual(s.legs.map((l) => Math.abs(l.turn) % 90), [0, 0, 0]);
  assert.equal(nextUnmeasured(s), 0);
  const c = closure(s)!;
  const p = points(s);
  // Closing line runs square (horizontal).
  near(p[3][1], p[0][1], 0.05);
  assert.ok(c.area > 50 && c.area < 70, `area ${c.area}`);
  // Measure the three lengths: it becomes the true rectangle.
  let m = s;
  [10, 6, 10].forEach((L, i) => (m = setLegLength(m, i, L)));
  assert.equal(nextUnmeasured(m), null);
  near(closure(m)!.area, 60, 0.5);
});

test("roof sketch: obstacles placed by distances from two walls", () => {
  const s = rect(10, 6);
  const p = placeByDistances(s, [0, 1], 1.2, [1, 2], 0.8, [3, 5])!;
  nearPt(p, [1.2, 9.2]);
  const ne = nearestEdges(s, p);
  assert.deepEqual(ne.map((e) => e.label), ["BC", "AB"]);
  near(ne[0].d, 0.8); near(ne[1].d, 1.2);
});

test("roof sketch: rough panel count drops when a tank is in the way, and the survey output has the obstacle", () => {
  const s = rect(12, 8);
  const free = estimatePanels(s)!;
  assert.ok(free.panels >= 18 && free.panels <= 40, `panels ${free.panels}`);
  const t = addObstacle(s, { kind: "TANK", x: 4, y: 6, w: 2, l: 2, h: 1.5 });
  const less = estimatePanels(t)!;
  assert.ok(less.panels < free.panels);
  const out = toSurvey(t);
  assert.equal(out.obstacles[0].kind, "TANK");
  assert.ok(out.obstacles[0].distanceFromCornerM);
  assert.equal(out.sketch.corners.length, 4);
});

test("roof sketch: an obstacle placed by the clear gap from two walls to its edge", async () => {
  const { gaps, placeByGaps } = await import("@/lib/survey/roof-sketch");
  const s = rect(10, 6); // A(0,0) B(0,10) C(6,10) D(6,0)
  const c = placeByGaps(s, [0, 1], 1, [1, 2], 0.5, [3, 5], 3, 2)!; // 3 wide (x), 2 long (y)
  nearPt(c, [2.5, 8.5]);
  const g = gaps(s, c, 3, 2);
  near(g.find((e) => e.label === "AB")!.d, 1);
  near(g.find((e) => e.label === "BC")!.d, 0.5);
});
