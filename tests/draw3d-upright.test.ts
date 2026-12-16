// Drawing upright in the 3D (a panel to fill a gap in a wall): the panel's footprint, base and height.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PANEL_T, uprightPanel } from "@/components/studio/draw3d";

test("upright panel: footprint along the bottom edge, thickness to the chosen side, base and height", () => {
  const c = uprightPanel([0, 0], [2, 0], 0.5, 3.5, 0)!;
  assert.equal(c.base, 0.5);
  assert.equal(c.h, 3);
  // centred on the line: half the thickness each way
  assert.deepEqual(c.outline.map((p) => p[1]).sort(), [-PANEL_T / 2, -PANEL_T / 2, PANEL_T / 2, PANEL_T / 2].map((v) => Math.round(v * 1000) / 1000).sort());
  const left = uprightPanel([0, 0], [2, 0], 3, 1, 1)!; // drawn top-down: still base 1, height 2
  assert.equal(left.base, 1);
  assert.equal(left.h, 2);
  assert.ok(left.outline.every((p) => p[1] >= 0), "left of a → b (+z here)");
  const right = uprightPanel([0, 0], [2, 0], 0, 1, -1)!;
  assert.ok(right.outline.every((p) => p[1] <= 0));
  assert.equal(uprightPanel([0, 0], [0, 0], 0, 1, 0), null);
  assert.equal(uprightPanel([0, 0], [1, 0], 1, 1, 0), null);
});

test("dimension length: true 3D length when drawn on the model, plan length otherwise", async () => {
  const { dimLen } = await import("@/lib/design/sketch");
  assert.equal(dimLen({ id: "a", a: [0, 0], b: [3, 4] }), 5);
  assert.equal(dimLen({ id: "b", a: [1, 1], b: [1, 1], ya: 0.5, yb: 3.5 }), 3); // straight up a pillar
  assert.ok(Math.abs(dimLen({ id: "c", a: [0, 0], b: [3, 0], ya: 0, yb: 4 }) - 5) < 1e-9);
});
