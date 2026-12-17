// Makes a 3D model small (the same steps as lib/processing/optimize.ts), run as its own process so the heavy work
// never freezes the web server: while a model is compressed, every page and download keeps answering. Started by
// lib/processing/optimize-child.ts with an input and an output file; prints one JSON line with the result.
// Plain JavaScript (no build step), so it runs on the host as it is.
import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";

const MAX_TEXTURE = 2048;
const [input, output] = process.argv.slice(2);

try { os.setPriority(10); } catch { /* not allowed on some hosts: runs at normal priority */ }

async function main() {
  const { NodeIO } = await import("@gltf-transform/core");
  const { ALL_EXTENSIONS } = await import("@gltf-transform/extensions");
  const { dedup, prune, weld, meshopt, textureCompress } = await import("@gltf-transform/functions");
  const { MeshoptDecoder, MeshoptEncoder } = await import("meshoptimizer");
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
  const deps = { "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder };
  try {
    // uploads exported with Draco compression can be read too
    const draco3d = (await import("draco3d")).default;
    deps["draco3d.decoder"] = await draco3d.createDecoderModule();
  } catch { /* not needed for most models */ }
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies(deps);

  const bytes = new Uint8Array(await readFile(input));
  const doc = await io.readBinary(bytes);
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
  const glb = await io.writeBinary(doc);
  await writeFile(output, glb);
  const mb = (n) => (n / 1048576).toFixed(1);
  process.stdout.write(JSON.stringify({ ok: true, before: bytes.byteLength, after: glb.byteLength,
    note: `model ${mb(bytes.byteLength)} MB → ${mb(glb.byteLength)} MB (geometry compressed${textures}; separate process)` }) + "\n");
}

main().then(() => process.exit(0), (e) => {
  process.stdout.write(JSON.stringify({ ok: false, error: String(e?.message ?? e).slice(0, 300) }) + "\n");
  process.exit(1);
});
