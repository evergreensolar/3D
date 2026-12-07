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

test("walkway adds walkways; tin roof is sloped", () => {
  assert.equal(layoutScene(base).walkways.length, 0);
  assert.ok(layoutScene({ ...base, walkway: true, panelCount: 9 }).walkways.length > 0);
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
