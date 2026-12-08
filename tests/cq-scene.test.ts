// Pure 3D layout for the quotation scene: panel count, roof fit, anchors for every hotspot.
import test from "node:test";
import assert from "node:assert/strict";
import { layoutScene } from "@/modules/configurator-quote/scene/layout";
import { SEED_SLOTS } from "@/modules/configurator-quote/seed/catalog";

const base = { panelCount: 6, floors: 1, roofType: "RCC" as const, walkway: false, panelWp: 550 };

test("one panel box per panel, all on the roof footprint", () => {
  for (const n of [1, 4, 6, 9, 17, 30]) {
    const l = layoutScene({ ...base, panelCount: n });
    assert.equal(l.panels.length, n);
    for (const p of l.panels) {
      assert.ok(Math.abs(p.pos[0]) < l.house.w / 2, `x inside roof for ${n}`);
      assert.ok(Math.abs(p.pos[2]) < l.house.d / 2, `z inside roof for ${n}`);
      assert.ok(p.pos[1] >= l.house.h, "panels sit above the roof");
    }
  }
});

test("floors raise the building; high-rise raises the panels", () => {
  const g1 = layoutScene(base), g3 = layoutScene({ ...base, floors: 3 });
  assert.ok(g3.house.h > g1.house.h);
  assert.equal(g3.house.storeys, 4);
  const high = layoutScene({ ...base, structure: { heightFrontM: 2.4, heightRearM: 2.9 } });
  assert.ok(high.panels[0].pos[1] > g1.panels[0].pos[1]);
});

test("walkway only on a tin shed, with a person walking on it; tin roof is sloped", () => {
  assert.equal(layoutScene(base).walkways.length, 0);
  assert.equal(layoutScene({ ...base, walkway: true, panelCount: 9 }).walkways.length, 0, "no walkway on RCC");
  const tinNo = layoutScene({ ...base, roofType: "TIN_SHED", walkway: false, panelCount: 9 });
  assert.equal(tinNo.walkways.length, 0);
  assert.equal(tinNo.person, null, "nobody walks on a tin shed without a walkway");
  const tin = layoutScene({ ...base, roofType: "TIN_SHED", walkway: true, panelCount: 9 });
  assert.ok(tin.walkways.length > 0);
  assert.ok(tin.person && tin.person.from[1] > tin.house.h, "the person walks on the walkway, on the roof");
  assert.equal(layoutScene({ ...base, roofType: "TIN_SHED" }).house.sloped, true);
});

test("every visible slot has a camera anchor for the fly-to", () => {
  const l = layoutScene(base);
  for (const s of SEED_SLOTS.filter((x) => x.kind !== "INFO")) assert.ok(l.anchors[s.key], `anchor for ${s.key}`);
});

test("layout is deterministic", () => {
  assert.deepEqual(layoutScene({ ...base, panelCount: 11 }), layoutScene({ ...base, panelCount: 11 }));
});

test("structure tiers set the panel rows: single tier = one east–west row", () => {
  const single = layoutScene({ ...base, panelCount: 6, tiers: 1 });
  assert.equal(new Set(single.panels.map((p) => p.pos[2])).size, 1);
  const two = layoutScene({ ...base, panelCount: 8, tiers: 2 });
  assert.equal(new Set(two.panels.map((p) => p.pos[2])).size, 2);
  for (const p of single.panels) assert.ok(Math.abs(p.pos[0]) < single.house.w / 2, "the roof grows to fit a long row");
});

test("two tiers = two panels one above the other on the same frame; spare places of the design stay empty", () => {
  const seven = layoutScene({ ...base, panelCount: 7, tiers: 2, designPanels: 10 });
  assert.equal(seven.table?.cols, 5);
  assert.equal(seven.panels.length, 7);
  // both tiers of a column share the same x and sit one above the other along the slope
  const col0 = seven.panels.filter((p) => p.pos[0] === seven.panels[0].pos[0]);
  assert.equal(col0.length, 2);
  assert.ok(col0[1].pos[1] > col0[0].pos[1] && col0[1].pos[2] < col0[0].pos[2], "upper tier is higher and further back");
  assert.ok(Math.abs(col0[0].pos[2] - col0[1].pos[2]) < 2.4, "no gap between the tiers: one frame, not two rows");
});

test("a 5′10″ person walks under the high-rise and beside the low-rise", () => {
  const low = layoutScene({ ...base, structure: { heightFrontM: 1.0, heightRearM: 1.5 }, tiers: 1 });
  const high = layoutScene({ ...base, structure: { heightFrontM: 2.4, heightRearM: 2.9 }, tiers: 1 });
  assert.equal(low.person?.under, false);
  assert.equal(high.person?.under, true);
  // the person's head clears the high-rise deck
  const panelLow = Math.min(...high.panels.map((p) => p.pos[1])) - high.house.h;
  assert.ok(panelLow > 1.83, `deck at ${panelLow} m`);
  assert.ok(low.la.height < layoutScene({ ...base, laExtensionM: 3 }).la.height, "LA extension makes the mast taller");
});
