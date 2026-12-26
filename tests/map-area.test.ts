import test from "node:test";
import assert from "node:assert/strict";
import { clipTile, drawnReach, mapHalf, MAP_HALF_WIDE, minPlanScale } from "@/lib/design/map-area";
import { newDesign } from "@/lib/design/types";
import { groundTiles } from "@/components/scene/SatelliteGround";

test("the studio map is a small square around the site and grows only for what is drawn", () => {
  const d = newDesign(22.6, 88.4, 550);
  assert.equal(mapHalf(d), 80);
  d.building.outline = [[-6, -5], [6, -5], [6, 5], [-6, 5]];
  assert.equal(mapHalf(d), 80);
  d.building.outline = [[-6, -5], [150, -5], [150, 5], [-6, 5]];
  assert.equal(mapHalf(d), 180); // 20 m of ground beyond the roof
  assert.equal(mapHalf(d, { x0: -300, z0: -10, x1: 10, z1: 10 }), 320); // the uploaded model counts too
  d.building.outline = [[-6, -5], [5000, -5], [5000, 5]];
  assert.equal(mapHalf(d), MAP_HALF_WIDE);
  assert.equal(drawnReach(d), 5000); // the plan can still be moved to it
});

test("map tiles are cut at the edge of the piece shown", () => {
  assert.equal(clipTile({ x: 80, z: 0, size: 40 }, 80), null);
  assert.deepEqual(clipTile({ x: 0, z: 0, size: 40 }, Infinity), { x: 0, z: 0, w: 40, h: 40, u: 0, v: 0, uw: 1, vh: 1 });
  assert.deepEqual(clipTile({ x: 60, z: -90, size: 40 }, 80), { x: 60, z: -80, w: 20, h: 30, u: 0, v: 0.25, uw: 0.5, vh: 0.75 });
  // the pieces together cover the whole square exactly once
  const parts = groundTiles(22.6, 88.4, 19, 80, "{z}/{x}/{y}").map((t) => clipTile(t, 80)).filter((c) => c !== null);
  const area = parts.reduce((s, c) => s + c.w * c.h, 0);
  assert.ok(Math.abs(area - 160 * 160) < 0.5, `area ${area}`);
  assert.ok(parts.length <= 16, `${parts.length} tiles`);
});

test("the plan can't be zoomed out past the map piece", () => {
  const s = minPlanScale(80, 1200, 800);
  assert.ok(160 * s < 800 && 160 * s > 600, `scale ${s}`);
});
