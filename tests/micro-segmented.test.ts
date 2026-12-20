// Segmented switch (components/ui/Segmented.tsx): where the sliding thumb goes and which option the keys move to.
// Pure logic only (no DOM in the test runner): components/ui/segmented-geometry.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { nextSegment, sameBox, tabStop, thumbBox } from "@/components/ui/segmented-geometry";

const track = { left: 100, top: 50, width: 200, height: 40 };

test("thumb: placed over the active option, relative to the track", () => {
  // track with 4px padding; second option starts 96px in
  const item = { left: 196, top: 54, width: 80, height: 32 };
  assert.deepEqual(thumbBox({ track, item }), { left: 96, top: 4, width: 80, height: 32 });
});

test("thumb: the track's border is taken off (absolute children start at the padding edge)", () => {
  const item = { left: 105, top: 55, width: 60, height: 30 };
  assert.deepEqual(thumbBox({ track, item, borderLeft: 1, borderTop: 1 }), { left: 4, top: 4, width: 60, height: 30 });
});

test("thumb: a sideways-scrolled track keeps the thumb on its option", () => {
  // option is at 10px on screen but the strip is scrolled by 120px: in the track's own space it sits at 130px
  const item = { left: 110, top: 54, width: 40, height: 32 };
  assert.equal(thumbBox({ track, item, scrollLeft: 120 })!.left, 130);
});

test("thumb: a scaled ancestor (zoom / scale-in) is divided out", () => {
  const scaled = { left: 100, top: 50, width: 100, height: 20 }; // drawn at half size
  const item = { left: 148, top: 52, width: 40, height: 16 };
  assert.deepEqual(thumbBox({ track: scaled, item, scale: 0.5 }), { left: 96, top: 4, width: 80, height: 32 });
  // a bad scale (0, NaN) counts as 1
  assert.equal(thumbBox({ track, item: { left: 120, top: 50, width: 10, height: 10 }, scale: 0 })!.left, 20);
  assert.equal(thumbBox({ track, item: { left: 120, top: 50, width: 10, height: 10 }, scale: Number.NaN })!.left, 20);
});

test("thumb: wrapped options (second row) move the thumb down too", () => {
  const item = { left: 104, top: 90, width: 70, height: 32 };
  assert.deepEqual(thumbBox({ track, item }), { left: 4, top: 40, width: 70, height: 32 });
});

test("thumb: nothing to point at gives null (no option picked, or the option is hidden)", () => {
  assert.equal(thumbBox({ track, item: null }), null);
  assert.equal(thumbBox({ track, item: undefined }), null);
  assert.equal(thumbBox({ track, item: { left: 0, top: 0, width: 0, height: 0 } }), null); // display: none
  assert.equal(thumbBox({ track, item: { left: 120, top: 54, width: 40, height: 0 } }), null);
});

test("thumb: sub-pixel positions are kept (to 1/100 px), so the thumb lines up exactly", () => {
  const b = thumbBox({ track: { left: 0.5, top: 0, width: 200, height: 40 }, item: { left: 60.833333, top: 4.25, width: 47.666666, height: 31.5 } })!;
  assert.deepEqual(b, { left: 60.33, top: 4.25, width: 47.67, height: 31.5 });
});

test("sameBox: tiny differences do not move the thumb, real ones do", () => {
  const a = { left: 10, top: 4, width: 50, height: 30 };
  assert.equal(sameBox(a, { ...a, left: 10.1 }), true);
  assert.equal(sameBox(a, { ...a, width: 51 }), false);
  assert.equal(sameBox(null, null), true);
  assert.equal(sameBox(a, null), false);
});

test("keys: arrows move and wrap round, Home/End jump, other keys do nothing", () => {
  const none = [false, false, false];
  assert.equal(nextSegment(0, "ArrowRight", none), 1);
  assert.equal(nextSegment(2, "ArrowRight", none), 0);
  assert.equal(nextSegment(0, "ArrowLeft", none), 2);
  assert.equal(nextSegment(1, "ArrowDown", none), 2);
  assert.equal(nextSegment(1, "ArrowUp", none), 0);
  assert.equal(nextSegment(1, "Home", none), 0);
  assert.equal(nextSegment(1, "End", none), 2);
  assert.equal(nextSegment(1, "Enter", none), null);
  assert.equal(nextSegment(1, "a", none), null);
});

test("keys: disabled options are skipped; none left gives null", () => {
  assert.equal(nextSegment(0, "ArrowRight", [false, true, false]), 2);
  assert.equal(nextSegment(2, "ArrowRight", [false, true, false]), 0);
  assert.equal(nextSegment(0, "ArrowLeft", [false, false, true]), 1);
  assert.equal(nextSegment(1, "Home", [true, false, false]), 1);
  assert.equal(nextSegment(0, "End", [false, false, true]), 1);
  assert.equal(nextSegment(0, "ArrowRight", [true, true]), null);
  assert.equal(nextSegment(0, "ArrowRight", []), null);
  // focus on none of them yet: right goes to the first, left to the last
  assert.equal(nextSegment(-1, "ArrowRight", [false, false]), 0);
  assert.equal(nextSegment(-1, "ArrowLeft", [false, false]), 1);
});

test("tab stop: the picked option, else the first that can be picked", () => {
  assert.equal(tabStop(1, [false, false, false]), 1);
  assert.equal(tabStop(-1, [false, false]), 0);
  assert.equal(tabStop(5, [false, false]), 0);
  assert.equal(tabStop(0, [true, false]), 1);
  assert.equal(tabStop(-1, [true, true]), -1);
});
