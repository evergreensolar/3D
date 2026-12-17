// The stored 3D model of a design version: model.glb (compressed, see optimize.ts) plus model.glb.gz, the same file
// gzipped — about 5× smaller again — which modern browsers download and unpack themselves (DecompressionStream).
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { isOptimized } from "./optimize";
import { optimizeGlbIsolated as optimizeGlb } from "./optimize-child";

export const gzKeyOf = (modelKey: string) => `${modelKey}.gz`;
const tryKeyOf = (modelKey: string) => `${modelKey}.upgrading`;
// gzip on the thread pool: gzipSync froze the whole server (every page and download) for a second or more per model
const gzipAsync = promisify(gzip);

export async function storeModel(modelKey: string, glb: Uint8Array) {
  const s = storage();
  await s.put(modelKey, glb, { contentType: "model/gltf-binary" });
  await s.put(gzKeyOf(modelKey), await gzipAsync(glb, { level: 9 }), { contentType: "application/gzip" });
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
 * A model is marked before it is compressed and unmarked after: if the server stops while compressing it (too big for
 * the host's memory), the next start only gzips that model as it is, so a restart never repeats the same crash.
 */
export async function upgradeStoredModels(log: (m: string) => void = (m) => console.log(`[models] ${m}`)) {
  if (g.__evgModelUpgrade) return;
  g.__evgModelUpgrade = true;
  const versions = await db.designVersion.findMany({ where: { status: "READY", modelKey: { not: null } }, select: { id: true, modelKey: true }, orderBy: { createdAt: "desc" } });
  let done = 0;
  for (const v of versions) {
    const key = v.modelKey!;
    try {
      const bytes = await upgradeModel(key, log);
      if (bytes != null) {
        await db.designVersion.update({ where: { id: v.id }, data: { modelBytes: bytes } });
        done++;
      }
    } catch (e) {
      log(`${key}: left as it is (${(e as Error).message})`);
    }
    await new Promise((r) => setTimeout(r, 1000)); // leave room for page requests
  }
  if (done) log(`${done} model(s) made smaller`);
}

/** One stored model: compressed (unless tried before or too big) and gzipped. Null when it already has its copy. */
export async function upgradeModel(key: string, log: (m: string) => void = () => {}): Promise<number | null> {
  const s = storage();
  if (await s.exists(gzKeyOf(key)).catch(() => false)) return null;
  let glb: Uint8Array = new Uint8Array(await s.get(key));
  const triedBefore = await s.exists(tryKeyOf(key)).catch(() => false);
  if (!isOptimized(glb) && !triedBefore && glb.byteLength <= MAX_UPGRADE_BYTES) {
    await s.put(tryKeyOf(key), Buffer.from(new Date().toISOString()), { contentType: "text/plain" });
    const r = await optimizeGlb(glb);
    glb = r.glb;
    log(`${key}: ${r.note}`);
  } else if (triedBefore) log(`${key}: compressing stopped the server before, only gzipped`);
  await storeModel(key, glb);
  await s.delete(tryKeyOf(key)).catch(() => {});
  return glb.byteLength;
}

/** Bigger stored models are only gzipped in the background (compressing them needs too much memory on a small host). */
const MAX_UPGRADE_BYTES = 120 * 1024 * 1024;
