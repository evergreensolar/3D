// Phone sketch: the closing wall fits by turning corners (lib/survey/roof-sketch.ts fitCorners), north on the
// sketch, and survey photos optional by default.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as R from "@/lib/survey/roof-sketch";
import { defaultConfig, normaliseConfig, rulesFrom } from "@/lib/survey/slot-config";

const lens = (s: R.RoofSketch) => s.legs.map((l) => l.len);

test("fit: a 1° slip on a rectangle is taken out, walls unchanged", () => {
  let s = R.emptyRoof();
  s = R.addLeg(s, 0, 10); s = R.addLeg(s, 90, 6); s = R.addLeg(s, 91, 10);
  s = R.close(s, 6);
  assert.ok(Math.abs(R.closure(s)!.computed - 6) > 0.01);
  const f = R.fitCorners(s);
  assert.equal(f.ok, true);
  assert.ok(f.maxChange < 2, `changed ${f.maxChange}`);
  assert.ok(Math.abs(R.closure(f.sketch)!.computed - 6) < 0.005);
  assert.deepEqual(lens(f.sketch), lens(s));
});

test("fit: the engineer's case (drawn 9 m, tape 8 m) connects; impossible lengths are refused", () => {
  let u = R.emptyRoof();
  u = R.addLeg(u, 0, 12); u = R.addLeg(u, 90, 5); u = R.addLeg(u, 90, 4); u = R.addLeg(u, -90, 4); u = R.addLeg(u, 90, 8);
  u = R.close(u);
  const g = R.fitCorners({ ...u, closeLen: 8 });
  assert.equal(g.ok, true);
  assert.ok(Math.abs(R.closure(g.sketch)!.computed - 8) < 0.005);
  assert.ok(g.changes.length > 0 && g.maxChange < 8);
  assert.deepEqual(lens(g.sketch), lens(u));
  const bad = R.fitCorners({ ...u, closeLen: 40 });
  assert.equal(bad.ok, false);
  assert.equal(bad.why, "impossible");
});

test("fit: a corner angle the engineer typed is kept", () => {
  let u = R.emptyRoof();
  u = R.addLeg(u, 0, 12); u = R.addLeg(u, 90, 5); u = R.addLeg(u, 90, 4); u = R.addLeg(u, -90, 4); u = R.addLeg(u, 90, 8);
  u = R.close(u);
  const v = R.setCornerAngle(u, 2, 90);
  const h = R.fitCorners({ ...v, closeLen: 8 });
  assert.equal(h.ok, true);
  assert.ok(!h.changes.some((c) => c.corner === 2), "C was typed and must stay");
  assert.ok(Math.abs((R.cornerAngle(h.sketch, 2) ?? 0) - 90) < 0.01);
});

test("north: set, from the compass along A–B, compass points, and in the survey", () => {
  let s = R.emptyRoof();
  s = R.addLeg(s, 0, 10); s = R.addLeg(s, 90, 6); s = R.addLeg(s, 90, 10); s = R.close(s, 6);
  assert.equal(R.compassOf(s, 0), null);
  // wall A→B is drawn "up"; the phone says it points east (90°): north is to the left on the sketch
  const n = R.northFromWall(s, 90)!;
  assert.equal(n, 270);
  s = R.setNorth(s, n);
  assert.equal(R.compassOf(s, 0), "E");
  assert.equal(R.compassOf(s, 270), "N");
  assert.equal(R.compassOf(s, 90), "S");
  assert.equal(R.setNorth(s, -30).north, 330);
  assert.equal(R.setNorth(s, null).north, undefined);
  assert.equal(R.toSurvey(s).sketch.north, 270);
});

test("survey form: photos are optional by default; the admin can make them required again", () => {
  const d = defaultConfig();
  assert.ok(d.slots.every((x) => x.required === false));
  assert.equal(d.obstaclePhoto, "optional");
  assert.equal(normaliseConfig({ slots: d.slots }).obstaclePhoto, "optional");
  const r = rulesFrom(normaliseConfig({ ...d, slots: d.slots.map((x) => (x.slot === "COMPASS" ? { ...x, required: true } : x)) }));
  assert.ok(!r.notRequired.includes("COMPASS"));
});

test("survey form: a form saved before (everything required) is read as optional; a new save keeps Required", async () => {
  const { FORM_VERSION } = await import("@/lib/survey/slot-config");
  const old = { slots: defaultConfig().slots.map((x) => ({ ...x, required: true })), obstaclePhoto: "required" };
  const c = normaliseConfig(old, { stored: true });
  assert.ok(c.slots.every((x) => !x.required));
  assert.equal(c.obstaclePhoto, "optional");
  const saved = normaliseConfig({ ...old, v: FORM_VERSION }, { stored: true });
  assert.ok(saved.slots.every((x) => x.required));
  assert.equal(saved.obstaclePhoto, "required");
  assert.ok(normaliseConfig(old).slots.every((x) => x.required), "what the admin sends is kept");
});

test("connect ends: 10 walls walked back to A with small angle slips; the end is joined to A, lengths kept", () => {
  // a true 10-cornered roof
  const truth: R.Pt[] = Array.from({ length: 10 }, (_, i) => { const a = (i / 10) * 2 * Math.PI; const r = i % 2 ? 9 : 11; return [r * Math.sin(a), r * Math.cos(a)] as R.Pt; });
  const legs = R.legsFrom([...truth, truth[0]]);
  // the engineer reads each corner 1–2° off, so the last wall ends beside A, not on it
  const slip = [0, 1.5, -1, 2, -1.5, 1, 1.8, -2, 1.2, -0.8];
  let s = R.emptyRoof();
  legs.forEach((l, i) => { s = { ...s, legs: [...s.legs, { turn: R.norm180(l.turn + slip[i]), len: l.len, measured: true }] }; });
  const gap = R.endGap(s)!;
  assert.ok(gap > 0.05, `end misses A by ${gap}`);
  const c = R.connectEnds(s);
  assert.equal(c.closed, true);
  assert.equal(c.legs.length, 9);
  assert.equal(c.closeLen, Math.round(legs[9].len * 1000) / 1000);
  const f = R.fitCorners(c);
  assert.equal(f.ok, true, f.why);
  assert.ok(Math.abs(R.closure(f.sketch)!.computed - c.closeLen!) < 0.005);
  assert.deepEqual(f.sketch.legs.map((l) => l.len), c.legs.map((l) => l.len));
  assert.ok(f.maxChange < 4, `max change ${f.maxChange}`);
});
