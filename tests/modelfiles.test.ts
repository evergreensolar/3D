import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { storage } from "@/lib/storage";
import { gzKeyOf, upgradeModel } from "@/lib/processing/modelfiles";
import { isOptimized } from "@/lib/processing/optimize";

process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = mkdtempSync(path.join(tmpdir(), "evg-models-")); // read on first use

const raw = readFileSync("public/samples/sample-rooftop.glb");

test("an old model is compressed once and gets its gzipped copy", async () => {
  const s = storage(), key = "projects/t/v1/model.glb";
  await s.put(key, raw, { contentType: "model/gltf-binary" });
  const bytes = await upgradeModel(key);
  const stored = await s.get(key);
  assert.ok(isOptimized(stored) && bytes === stored.length && stored.length < raw.length);
  assert.ok(gunzipSync(await s.get(gzKeyOf(key))).equals(stored), "the gzipped copy is the same model");
  assert.equal(await s.exists(`${key}.upgrading`), false, "no mark left behind");
  assert.equal(await upgradeModel(key), null, "nothing to do the second time");
});

test("a model whose compression stopped the server before is only gzipped (no crash loop)", async () => {
  const s = storage(), key = "projects/t/v2/model.glb";
  await s.put(key, raw, { contentType: "model/gltf-binary" });
  await s.put(`${key}.upgrading`, Buffer.from("earlier"), { contentType: "text/plain" }); // as left by a crash
  const notes: string[] = [];
  await upgradeModel(key, (m) => notes.push(m));
  assert.ok((await s.get(key)).equals(raw), "model left as it was");
  assert.ok(gunzipSync(await s.get(gzKeyOf(key))).equals(raw));
  assert.equal(await s.exists(`${key}.upgrading`), false);
  assert.match(notes.join(" "), /only gzipped/);
});
