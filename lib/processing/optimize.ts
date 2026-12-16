// Makes the 3D model small for the browser: duplicates merged, geometry compressed (EXT_meshopt_compression, which
// every viewer here decodes) and textures turned into WebP of at most 2048 px. A 30 MB SketchUp export typically
// becomes a few MB, which is what decides how fast the 3D opens on a slow office line.
import type { Document } from "@gltf-transform/core";

export const OPTIMIZED_MARK = "EXT_meshopt_compression";
const MAX_TEXTURE = 2048;

export interface OptimizeResult {
  glb: Uint8Array;
  before: number;
  after: number;
  /** What was done, for the processing log. */
  note: string;
}

async function io() {
  const { NodeIO } = await import("@gltf-transform/core");
  const { ALL_EXTENSIONS } = await import("@gltf-transform/extensions");
  const { MeshoptDecoder, MeshoptEncoder } = await import("meshoptimizer");
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
  const deps: Record<string, unknown> = { "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder };
  try {
    // uploads exported with Draco compression can be read too
    const draco3d = (await import("draco3d")).default as unknown as { createDecoderModule: () => Promise<unknown>; createEncoderModule: () => Promise<unknown> };
    deps["draco3d.decoder"] = await draco3d.createDecoderModule();
  } catch { /* not needed for most models */ }
  return { io: new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies(deps), MeshoptEncoder };
}

/** True when the GLB was already made small by this step (its JSON lists the meshopt extension). */
export function isOptimized(glb: Uint8Array): boolean {
  if (glb.byteLength < 20) return false;
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) return false; // "glTF"
  const len = dv.getUint32(12, true);
  const json = new TextDecoder().decode(glb.subarray(20, 20 + Math.min(len, glb.byteLength - 20)));
  try {
    const j = JSON.parse(json) as { extensionsUsed?: string[] };
    return !!j.extensionsUsed?.includes(OPTIMIZED_MARK);
  } catch {
    return false;
  }
}

export async function optimizeGlb(input: Uint8Array): Promise<OptimizeResult> {
  const { io: nio, MeshoptEncoder } = await io();
  const { dedup, prune, weld, meshopt, textureCompress } = await import("@gltf-transform/functions");
  const doc: Document = await nio.readBinary(input);
  const steps = [dedup(), weld(), prune({ keepLeaves: true })];
  let textures = "";
  try {
    const sharp = (await import("sharp")).default;
    if (doc.getRoot().listTextures().length) {
      steps.push(textureCompress({ encoder: sharp, targetFormat: "webp", resize: [MAX_TEXTURE, MAX_TEXTURE], quality: 82 }));
      textures = `, textures WebP ≤ ${MAX_TEXTURE} px`;
    }
  } catch {
    textures = ", textures kept (image tool not available)";
  }
  // 16-bit positions: about 0.1 mm on a panel, a few mm on a whole building — far below what shading needs
  steps.push(meshopt({ encoder: MeshoptEncoder, level: "medium", quantizePosition: 16 }));
  await doc.transform(...steps);
  const glb = await nio.writeBinary(doc);
  const mb = (n: number) => (n / 1048576).toFixed(1);
  return { glb, before: input.byteLength, after: glb.byteLength, note: `model ${mb(input.byteLength)} MB → ${mb(glb.byteLength)} MB (geometry compressed${textures})` };
}
