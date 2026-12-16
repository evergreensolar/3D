// The stored 3D model of a design version: model.glb (compressed, see optimize.ts) plus model.glb.gz, the same file
// gzipped — about 5× smaller again — which modern browsers download and unpack themselves (DecompressionStream).
import { gzipSync } from "node:zlib";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { isOptimized, optimizeGlb } from "./optimize";

export const gzKeyOf = (modelKey: string) => `${modelKey}.gz`;

export async function storeModel(modelKey: string, glb: Uint8Array) {
  const s = storage();
  await s.put(modelKey, glb, { contentType: "model/gltf-binary" });
  await s.put(gzKeyOf(modelKey), gzipSync(glb, { level: 9 }), { contentType: "application/gzip" });
}

/** Signed links to the model and, when stored, its gzipped copy. */
export async function modelUrls(modelKey: string, expiresInSec: number) {
  const s = storage();
  const [modelUrl, gz] = await Promise.all([s.getUrl(modelKey, { expiresInSec }), s.exists(gzKeyOf(modelKey)).catch(() => false)]);
  return { modelUrl, modelGzUrl: gz ? await s.getUrl(gzKeyOf(modelKey), { expiresInSec }) : null };
}

const g = globalThis as unknown as { __evgModelUpgrade?: boolean };

/**
 * Once after a deploy: models processed before compression existed are compressed and get their gzipped copy, one at
 * a time in the background. The panels file and the shading stay as they are (same shapes, same places).
 */
export async function upgradeStoredModels(log: (m: string) => void = (m) => console.log(`[models] ${m}`)) {
  if (g.__evgModelUpgrade) return;
  g.__evgModelUpgrade = true;
  const s = storage();
  const versions = await db.designVersion.findMany({ where: { status: "READY", modelKey: { not: null } }, select: { id: true, modelKey: true }, orderBy: { createdAt: "desc" } });
  let done = 0;
  for (const v of versions) {
    const key = v.modelKey!;
    try {
      const hasGz = await s.exists(gzKeyOf(key)).catch(() => false);
      if (hasGz) continue;
      let glb: Uint8Array = new Uint8Array(await s.get(key));
      if (!isOptimized(glb)) {
        const r = await optimizeGlb(glb);
        glb = r.glb;
        log(`${key}: ${r.note}`);
      }
      await storeModel(key, glb);
      await db.designVersion.update({ where: { id: v.id }, data: { modelBytes: glb.byteLength } });
      done++;
    } catch (e) {
      log(`${key}: left as it is (${(e as Error).message})`);
    }
    await new Promise((r) => setTimeout(r, 200)); // leave room for page requests
  }
  if (done) log(`${done} model(s) made smaller`);
}
