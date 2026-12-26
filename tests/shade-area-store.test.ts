import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import * as THREE from "three";
const dir = mkdtempSync(path.join(os.tmpdir(), "evg-area-test-"));
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = path.join(dir, "storage");

const site = { latitude: 22.57, longitude: 88.36, northOffsetDeg: 0 };

test("the shade-free area worked out on the server for an older design is the viewer's own, and is kept beside the model", async () => {
  const { buildShadeArea } = await import("../scripts/build-shade-area.mjs" as string) as { buildShadeArea: (f: string) => Promise<string> };
  const { storage } = await import("@/lib/storage");
  const { areaKeyOf, fillShadeArea, summaryWithArea } = await import("@/lib/processing/shade-area-store");
  const { computeShadeArea } = await import("@/lib/scene/shade-area");
  const { DesignStage } = await import("@/lib/scene/stage");
  const { deserializePanels, serializePanels } = await import("@/lib/scene/panels");
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  (globalThis as { document?: unknown }).document ??= { createElement: () => ({ getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }) }) };
  const glb = readFileSync("public/samples/sample-rooftop.glb");
  const load = async () => (await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer, "")).scene as THREE.Group;
  const o = { lat: site.latitude, lng: site.longitude, northOffsetDeg: 0 };
  const file = JSON.parse(JSON.stringify(serializePanels(new DesignStage(await load(), o).panels)));
  const viewer = await computeShadeArea({ ...o, engine: new DesignStage(await load(), { ...o, panels: deserializePanels(file) }).engine });

  const script = await buildShadeArea(path.join(dir, "child.mjs"));
  const v = { modelKey: "projects/t/v1/model.glb", panelsKey: "projects/t/v1/panels.json", processedAt: new Date("2026-01-05T00:00:00Z"), shadingSummary: { annualPct: 4 } };
  await storage().put(v.modelKey, glb, { contentType: "model/gltf-binary" });
  await storage().put(v.panelsKey, Buffer.from(JSON.stringify(file)), { contentType: "application/json" });
  assert.deepEqual(await summaryWithArea(site, v), { annualPct: 4 }, "nothing yet: the viewer works it out as before");
  assert.equal(await fillShadeArea(site, v, script), true);
  assert.deepEqual(await summaryWithArea(site, v), { annualPct: 4, shadeArea: JSON.parse(JSON.stringify(viewer)) });
  assert.deepEqual(v.shadingSummary, { annualPct: 4 }, "the version itself is not changed");
  assert.equal(await fillShadeArea(site, v, script), false, "once only");
  // another place, north or processing: void
  assert.deepEqual(await summaryWithArea({ ...site, northOffsetDeg: 20 }, v), { annualPct: 4 });
  assert.deepEqual(await summaryWithArea(site, { ...v, processedAt: new Date() }), { annualPct: 4 });
  // figures of its own are never replaced
  const own = { shadeArea: { rev: 1, kind: "none" } };
  assert.deepEqual(await summaryWithArea(site, { ...v, shadingSummary: own }), own);

  // a file that cannot be opened: tried twice, then left to the browser
  const bad = { ...v, modelKey: "projects/t/v2/model.glb" };
  await storage().put(bad.modelKey, Buffer.from("not a model"), { contentType: "model/gltf-binary" });
  await assert.rejects(fillShadeArea(site, bad, script));
  await assert.rejects(fillShadeArea(site, bad, script));
  assert.equal(await fillShadeArea(site, bad, script), false);
  assert.deepEqual(await summaryWithArea(site, bad), { annualPct: 4 });
  assert.equal(await storage().exists(areaKeyOf(bad.modelKey)), true);
  rmSync(dir, { recursive: true, force: true });
});
