// Loads the library objects a design uses (trees, ladders, stairs …) and fits each one: footprint centred on its
// own origin, its lowest point at y = 0, so it stands on whatever surface it is put on.
import * as THREE from "three";
import type { Design } from "./types";
import { loadModel } from "@/lib/scene/load";
import { prepareModel } from "@/lib/scene/stage";

/** Fitted models by url. */
export type ObjectModels = Record<string, THREE.Object3D>;

export const OBJECT_URL = /^\/api\/team\/objects\/[a-z0-9]{10,40}\/model$/i;
const cache = new Map<string, Promise<THREE.Object3D>>();
const done = new Map<string, THREE.Object3D>();

/** Wraps a model so its footprint centre is at the origin and its bottom at y = 0; returns it with its size. */
export function fitModel(o: THREE.Object3D): { object: THREE.Object3D; size: [number, number, number] } {
  o.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(o);
  const g = new THREE.Group();
  if (box.isEmpty()) { g.add(o); return { object: g, size: [1, 1, 1] }; }
  o.position.sub(new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2));
  g.add(o);
  const r = (v: number) => Math.max(0.01, Math.round(v * 1000) / 1000);
  return { object: g, size: [r(box.max.x - box.min.x), r(box.max.y - box.min.y), r(box.max.z - box.min.z)] };
}

export function loadObject(url: string): Promise<THREE.Object3D> {
  if (!cache.has(url)) {
    // the fixed address answers with a freshly signed link; the link itself is loaded, so it can fall back when needed
    const link = OBJECT_URL.test(url) ? fetch(`${url}?link=1`).then((r) => { if (!r.ok) throw new Error(`server answered ${r.status}`); return r.json() as Promise<{ url: string }>; }).then((j) => j.url) : Promise.resolve(url);
    const p = link.then((u) => loadModel(u, "GLB")).then((o) => { prepareModel(o); const f = fitModel(o).object; done.set(url, f); return f; });
    p.catch(() => cache.delete(url)); // tried again next time
    cache.set(url, p);
  }
  return cache.get(url)!;
}

/** The objects a design uses; one that can't be loaded is left out (and named in `failed`). */
export async function objectsFor(d: Design, failed?: string[]): Promise<ObjectModels> {
  // only our own library addresses are loaded (a design is data; it never sends the browser elsewhere)
  const urls = [...new Set((d.objects ?? []).map((o) => o.url))].filter((u) => OBJECT_URL.test(u));
  const out: ObjectModels = {};
  await Promise.all(urls.map(async (u) => {
    try { out[u] = await loadObject(u); }
    catch (e) { console.error("Object model could not be loaded:", u, e); failed?.push((d.objects ?? []).find((o) => o.url === u)?.name ?? "an object"); }
  }));
  return out;
}

/** The objects already loaded (for quick work such as the shade map; nothing is waited for). */
export function loadedObjects(): ObjectModels { return Object.fromEntries(done); }
