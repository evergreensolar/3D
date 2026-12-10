// Fixed kits use their own structure designs; structure size and heights read from a 3D model's points.
import test from "node:test";
import assert from "node:assert/strict";
import { measurePoints } from "@/modules/configurator-quote/scene/measure";
import { designsFor } from "@/modules/configurator-quote/engine/structure";
import { price } from "@/modules/configurator-quote/engine/pricing";
import { SEED_CATALOG } from "@/modules/configurator-quote/seed/catalog";
import type { Catalog } from "@/modules/configurator-quote/engine/types";

/** A tilted table: 4 m wide (x), 2.2 m deep (z); front edge 1 m high at z = 1.1, rear 1.6 m at z = -1.1. */
function table(scale = 1) {
  const pts: number[] = [];
  for (let x = -2; x <= 2; x += 0.25) for (let z = -1.1; z <= 1.1001; z += 0.1) {
    const y = 1 + ((1.1 - z) / 2.2) * 0.6;
    pts.push(x * scale, y * scale, z * scale, x * scale, 0, z * scale);
  }
  return pts;
}

test("measures footprint and front / rear height of a tilted table", () => {
  const m = measurePoints(table())!;
  assert.equal(m.unit, "m");
  assert.equal(m.widthM, 4);
  assert.equal(m.depthM, 2.2);
  assert.ok(Math.abs(m.heightFrontM - 1.03) < 0.05, `front ${m.heightFrontM}`);
  assert.equal(m.heightRearM, 1.6);
});

test("a model exported in millimetres is scaled to metres", () => {
  const m = measurePoints(table(1000))!;
  assert.equal(m.unit, "mm");
  assert.equal(m.widthM, 4);
  assert.equal(m.heightRearM, 1.6);
});

test("a kit uses its own structure design; standard packages never do", () => {
  const cat: Catalog = structuredClone(SEED_CATALOG);
  const kit = cat.packages.find((p) => p.type === "FIXED_KIT")!;
  const opt = kit.defaults.structure;
  cat.structureDesigns!.push({ key: "kit-own", optionKey: opt, minPanels: 1, maxPanels: kit.baselinePanelCount, tiers: 1, cost: 15000, name: { en: "Kit", bn: "কিট" }, kitKey: kit.key });
  assert.deepEqual(designsFor(cat, opt, kit.key).map((d) => d.key), ["kit-own"]);
  assert.ok(!designsFor(cat, opt).some((d) => d.key === "kit-own"));
  const r = price(cat, { requestedKw: 3, choices: {}, packageKey: kit.key });
  assert.equal(r.structure?.designKey, "kit-own");
  assert.equal(r.total, kit.basePrice, "the kit's own structure is in the kit price");
  const std = price(cat, { requestedKw: 3, choices: {} });
  assert.notEqual(std.structure?.designKey, "kit-own");
});
