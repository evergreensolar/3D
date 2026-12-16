// Guided roof measuring (lib/survey/guided.ts): sensor turns, drift taken out, north, tape readings, cross-questions.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as G from "@/lib/survey/guided";
import * as R from "@/lib/survey/roof-sketch";

/** A walk round a shape: true sketch headings, lengths; gyro starts at `off` and drifts `dr` °/ms; compass = north + heading. */
function walk(hs: number[], lens: number[], o: { off?: number; dr?: number; compassAB?: number; session?: (k: number) => string; check?: boolean } = {}): G.Run {
  const off = o.off ?? 37, dr = o.dr ?? 0, cab = o.compassAB ?? 20;
  const cap = (h: number, t: number, k: number): G.Cap => ({ rel: G.wrap(off + h + dr * t), abs: G.wrap(cab + h), t, session: o.session ? o.session(k) : "s1" });
  const walls: G.Wall[] = hs.map((h, k) => ({ cap: cap(h, k * 30000, k), len: lens[k], lenFrom: "typed" }));
  return { v: 1, walls, closed: true, check: o.check === false ? null : cap(0, hs.length * 30000, 0), accepted: [] };
}

test("guided: a 10 × 6 roof walked clockwise becomes a closed 10 × 6 sketch with north", () => {
  const r = G.finish(walk([0, 90, 180, 270], [10, 6, 10, 6]));
  assert.ok(r.sketch);
  assert.deepEqual(r.sketch!.legs.map((l) => [l.turn, l.len]), [[0, 10], [90, 6], [90, 10]]);
  assert.equal(r.sketch!.closeLen, 6);
  assert.ok(Math.abs(R.closure(r.sketch!)!.computed - 6) < 0.005);
  // A–B points to compass 20°, it is "up" on the sketch: north is 20° to the left
  assert.equal(r.north!.north, 340);
  assert.equal(r.sketch!.north, 340);
  assert.equal(G.openQuestions({ ...walk([0, 90, 180, 270], [10, 6, 10, 6]) }, r.questions).length, 0);
});

test("guided: gyroscope drift is measured on the A–B check and taken out of every corner", () => {
  const run = walk([0, 90, 180, 270], [10, 6, 10, 6], { dr: 0.00005 }); // 6° over the walk
  assert.ok(Math.abs(G.drift(run)!.deg - 6) < 0.01);
  const t = G.turns(run);
  for (let k = 1; k < 4; k++) assert.ok(Math.abs(t[k].turn! - 90) < 0.01, `corner ${k}: ${t[k].turn}`);
  const r = G.finish(run);
  assert.ok(r.questions.some((q) => q.id === "driftok"));
  // without the check, the drift stays in and the fit has to take it out
  const r2 = G.finish({ ...run, check: null });
  assert.ok(r2.questions.some((q) => q.id === "nocheck"));
});

test("guided: an odd-shaped roof (L) with a 2° slip closes by small corner changes", () => {
  // L shape: 12 up, right 5, right 4 (down), left 4 (right), right 8 (down), right back 9 … the true closing is 9
  const hs = [0, 90, 180, 90, 180, 270], lens = [12, 5, 4, 4, 8, 9];
  const run = walk(hs, lens);
  run.walls[2].cap!.rel = G.wrap(run.walls[2].cap!.rel! + 2); // the phone was 2° off on wall C–D
  const r = G.finish(run);
  assert.ok(r.sketch);
  assert.ok(r.fit?.ok, "fitted");
  assert.ok(Math.abs(R.closure(r.sketch!)!.computed - 9) < 0.005);
  assert.ok(!r.questions.some((q) => q.tone === "ask"), JSON.stringify(r.questions.map((q) => q.id)));
});

test("guided: cross-questions for a wrong length, a straight 'corner', the phone turned back, and crossing", () => {
  const bad = G.finish(walk([0, 90, 180, 270], [10, 6, 10, 16]));
  // the closing wall says 16 m where the others give 6 m: the fit must bend corners a lot, and the system asks
  assert.ok(bad.questions.some((q) => q.tone === "ask" && /^(nofit|fitbig|lastdir)/.test(q.id)), JSON.stringify(bad.questions.map((q) => q.id)));
  const way = G.finish(walk([0, 90, 180, 270], [10, 6, 10, 40]));
  assert.ok(way.questions.some((q) => q.id === "nofit"));
  const straight = walk([0, 3, 93, 183, 273], [5, 5, 6, 10, 6]);
  assert.ok(G.cornerQuestions(straight, 1).some((q) => q.id === "straight-1"));
  const back = walk([0, 90, 270, 270], [10, 6, 10, 6]);
  assert.ok(G.cornerQuestions(back, 2).some((q) => q.id === "back-2"));
  const tiny = walk([0, 90, 180, 270], [10, 0.1, 10, 0.1]);
  assert.ok(G.lengthQuestions(tiny, 1).some((q) => q.id === "short-1"));
  const accepted = { ...tiny, accepted: ["short-1"] };
  assert.ok(!G.openQuestions(accepted, G.lengthQuestions(accepted, 1)).length);
});

test("guided: after the app was closed the corner falls back to the compass, and says so", () => {
  const run = walk([0, 90, 180, 270], [10, 6, 10, 6], { session: (k) => (k < 2 ? "s1" : "s2") });
  const t = G.turns(run);
  assert.equal(t[1].from, "gyro");
  assert.equal(t[2].from, "compass");
  assert.equal(t[2].turn, 90);
  assert.ok(G.cornerQuestions(run, 2).some((q) => q.id === "nogyro-2"));
});

test("guided: tape readings", () => {
  assert.deepEqual(G.tapeToMetres("804"), { m: 8.04, askMetres: false });
  assert.deepEqual(G.tapeToMetres("8.04"), { m: 8.04, askMetres: false });
  assert.deepEqual(G.tapeToMetres("4"), { m: null, askMetres: true });
  assert.deepEqual(G.tapeToMetres("4", 8), { m: 8.04, askMetres: false });
  assert.deepEqual(G.tapeToMetres("35", 12), { m: 12.35, askMetres: false });
  assert.equal(G.tapeToMetres("x").m, null);
  assert.deepEqual(G.numbersIn("|| 803 ' 804 | 8,05 m"), ["803", "804", "8.05"]);
  assert.equal(G.headingFromAlpha(30), 330);
  assert.ok(G.isFlat(3, -4) && !G.isFlat(40, 0));
  assert.ok(G.circSpread([359, 1, 2]) < 2.1);
});

test("guided: tape photos go with the survey as optional slots named after the wall", async () => {
  const F = await import("@/lib/survey/form");
  const { slotLabel } = await import("@/lib/erp/schema");
  const d = F.demoRequest({ name: "T", email: "", mobile: "9876500021" });
  const f = F.newForm(d.request, d.prefill);
  let s = R.emptyRoof(); s = R.addLeg(s, 0, 10); s = R.addLeg(s, 90, 6); s = R.addLeg(s, 90, 10); s = R.close(s, 6);
  const meta = { name: "t.jpg", type: "image/jpeg", size: 1000, at: new Date().toISOString() };
  const g = { ...f, sketch: s, files: { [F.tapeSlot(0)]: meta, [F.tapeSlot(3)]: meta } };
  const tape = F.slotsFor(g).filter((x) => x.slot.startsWith("EXTRA_TAPE_"));
  assert.deepEqual(tape.map((x) => [x.slot, x.en, x.required]), [["EXTRA_TAPE_1", "Tape photo: wall A–B", false], ["EXTRA_TAPE_4", "Tape photo: wall D–A", false]]);
  assert.equal(slotLabel("EXTRA_TAPE_4"), "Tape photo, wall 4");
});

test("phone pose: flat uses the top, upright uses the back, in between is refused", async () => {
  const G = await import("@/lib/survey/guided");
  const near = (a: number | null, b: number) => assert.ok(a != null && Math.abs(((a - b + 540) % 360) - 180) < 0.5, `${a} vs ${b}`);
  const f = G.phonePose(30, 2, -3); assert.equal(f.pose, "flat"); near(f.heading, 330);
  // tipping the top up to straight: the back now faces where the top pointed
  const u = G.phonePose(30, 90, 0); assert.equal(u.pose, "upright"); near(u.heading, 330);
  const u2 = G.phonePose(30, 80, 0); assert.equal(u2.pose, "upright"); near(u2.heading, 330); // leaning back a little: same facing
  assert.ok(Math.abs(G.phonePose(30, 80, 5).heading! - 325) < 0.5, "twisted sideways 5°: the back turns about 5°");
  // landscape, held upright
  const l = G.phonePose(0, 0, 90); assert.equal(l.pose, "upright");
  assert.equal(G.phonePose(30, 45, 0).pose, "tilted");
  assert.equal(G.phonePose(null, 0, 0).pose, "tilted");
  // the wall runs a quarter turn to the side of the next corner
  near(G.wallHeading(0, "upright", 1), 90);
  near(G.wallHeading(0, "upright", -1), 270);
  near(G.wallHeading(10, "flat", -1), 10);
});

test("a roof measured upright (back on the wall) closes like one measured flat", async () => {
  const G = await import("@/lib/survey/guided");
  // a 10 × 6 rectangle walked clockwise from above (east, south, west, north), standing inside facing each wall:
  // the next corner is then on the left, and the back faces the wall (outward = heading − 90)
  const run = G.newRun();
  const hs = [90, 180, 270, 0], lens = [10, 6, 10, 6];
  run.side = -1;
  run.walls = hs.map((h, i) => {
    const back = (h - 90 + 360) % 360; // where the back faces (outward, to the left of the walk)
    const c = { rel: G.wallHeading(back, "upright", -1), abs: G.wallHeading(back, "upright", -1), t: 1000 + i, session: "s", pose: "upright" as const };
    return { cap: c, len: lens[i] };
  });
  run.closed = true;
  run.check = { ...run.walls[0].cap!, t: 2000 };
  const r = G.finish(run);
  assert.ok(r.sketch, "a sketch comes out");
  assert.ok(!r.questions.some((q) => q.id === "nofit" || q.id.startsWith("fitbig")), JSON.stringify(r.questions.map((q) => q.id)));
});
