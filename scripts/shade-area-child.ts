// Works out the shade-free area of one stored design in its own process, with the same code as the 3D viewer
// (lib/processing/shade-area-store.ts starts it). Made into one file, scripts/built/shade-area.mjs, before every build.
// Usage: node shade-area.mjs job.json — prints one line: {"ok":true,"area":…} or {"ok":false,"error":…}
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { deserializePanels, type PanelsFile } from "../lib/scene/panels";
import { markMerged } from "../lib/scene/roof-names";
import { computeShadeArea } from "../lib/scene/shade-area";
import { DesignStage } from "../lib/scene/stage";

export interface ShadeAreaJob { model: string; panels: PanelsFile | null; lat: number; lng: number; northOffsetDeg: number }

// nothing is drawn here: the compass picture on the ground and the model's own pictures are left empty
const pen = new Proxy({}, { get: () => () => {}, set: () => true });
(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas ??= class { getContext() { return pen; } };

async function main() {
  const job = JSON.parse(readFileSync(process.argv[2], "utf8")) as ShadeAreaJob;
  const file = readFileSync(job.model);
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  loader.register(() => ({ name: "no-pictures", loadTexture: () => Promise.resolve(new THREE.Texture()) }) as never);
  const gltf = await loader.parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer, "");
  const o = { lat: job.lat, lng: job.lng, northOffsetDeg: job.northOffsetDeg };
  const stage = new DesignStage(markMerged(gltf), { ...o, panels: job.panels?.panels?.length ? deserializePanels(job.panels) : null });
  return computeShadeArea({ ...o, engine: stage.engine, sliceMs: 1000 });
}

main().then(
  (area) => { process.stdout.write(`${JSON.stringify({ ok: true, area })}\n`); },
  (e) => { process.stdout.write(`${JSON.stringify({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) })}\n`); process.exitCode = 1; },
);
