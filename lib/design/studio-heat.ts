"use client";
// The Design Studio's shade heat map: of the roof outline drawn, of the blocks pulled up, or of the uploaded model's own
// roof. Its height above the roof is the one the shade-free area and the customer's heat map use (scene/shade-area.ts
// panelHeights): of the panels in the design, one for each surface; only without panels the height set for new ones.
import * as THREE from "three";
import { buildHeatMap, type HeatMap } from "@/lib/scene/heatmap";
import { buildRoofHeat } from "@/lib/scene/roofheat";
import { panelHeights } from "@/lib/scene/shade-area";
import type { SurfaceHeight } from "@/lib/scene/shade-area-result";
import { ShadingEngine } from "@/lib/scene/shading";
import { detectPanels } from "@/lib/scene/panels";
import { withoutPanels } from "./base";
import { buildDesignScene, type LibraryModels } from "./build3d";
import { pointInPolygon, standAt } from "./layout";
import { inFace } from "./sketch";
import type { Design } from "./types";

export interface HeatInput {
  d: Design;
  /** The uploaded model as placed (placeBase); null without one. */
  base: THREE.Object3D | null;
  /** Library objects, by address (objects3d.ts). */
  objs: Record<string, THREE.Object3D>;
  cancelled?: () => boolean;
}

/** The scene of a design with the uploaded model in it. */
function sceneOf(i: Pick<HeatInput, "d" | "base" | "objs">, lib: LibraryModels = {}): THREE.Group {
  const all = new THREE.Group();
  all.add(buildDesignScene({ ...i.d, objects: (i.d.objects ?? []).filter((o) => o.shade !== false) }, lib, i.objs));
  if (i.base) all.add(i.base.clone(true));
  all.updateMatrixWorld(true);
  return all;
}

/** The last scene looked at, for a moment: without structures of the design's own, the heights and the map look at the same one. */
let last: { of: unknown[]; engine: ShadingEngine } | null = null;
function engineOf(i: Pick<HeatInput, "d" | "base" | "objs">, lib: LibraryModels = {}): ShadingEngine {
  const of = [i.base, castKey(i.d), JSON.stringify(i.d.blocks), Object.keys(i.objs).length, Object.keys(lib).length];
  if (last && last.of.every((x, k) => x === of[k])) return last.engine;
  const all = sceneOf(i, lib);
  last = { of, engine: new ShadingEngine(all, detectPanels(all)) };
  return last.engine;
}

/** How high the panels of the design are above each surface they stand on (or beside); null without panels, or no roof for sure. */
export async function studioHeights(i: HeatInput & { lib: LibraryModels }): Promise<SurfaceHeight[] | null> {
  if (!i.d.blocks.length && !i.base) return null;
  const engine = engineOf(i, i.lib);
  return engine.panels.length ? panelHeights({ engine, lat: i.d.site.lat, lng: i.d.site.lng, northOffsetDeg: 0, cancelled: i.cancelled }) : null;
}

/** The map; `at` counts when there are no `heights`. Null: no roof (yet), or no longer wanted. */
export async function studioHeat(i: HeatInput & { heights: SurfaceHeight[] | null; at: number }): Promise<HeatMap | null> {
  const { d, base } = i, ol = d.building.outline, bare = { ...i, d: { ...d, blocks: [] } };
  const tops = (d.sketch?.solids ?? []).filter((s) => s.h > 0.5);
  // an uploaded model has its own roof: what is pulled up beside or on it only adds to that
  const areas = ol.length >= 3 ? [ol] : base ? [] : tops.map((s) => s.outline);
  if (!areas.length && !base) return null;
  const { lat, lng } = d.site, { heights, at, cancelled } = i;
  if (!areas.length) {
    // no outline drawn: the roof is found in the uploaded model itself (blocks pulled up are in the scene too)
    return buildRoofHeat({ engine: engineOf(bare), lat, lng, heights, at, cancelled });
  }
  const xs = areas.flat().map((q) => q[0]), zs = areas.flat().map((q) => q[1]);
  const roots: THREE.Object3D[] = [sceneOf({ ...bare, base: null }).children[0]];
  if (base) roots.push(withoutPanels(base));
  return buildHeatMap({
    roots, bounds: { x0: Math.min(...xs), z0: Math.min(...zs), x1: Math.max(...xs), z1: Math.max(...zs) },
    inside: ol.length >= 3 ? (q) => pointInPolygon(q, ol) : (q) => tops.some((s) => inFace(q, s)),
    surface: (q) => standAt(d, q), at, heights, lat, lng, cancelled,
  });
}

/** What the map depends on besides its heights: all that casts shade, the roof and the place (not the colours). */
export const castKey = (d: Design) =>
  JSON.stringify([d.building, d.obstacles, d.objects, d.sketch?.solids, d.base, d.site.lat, d.site.lng], (k, v) => (k === "color" || k === "colors" || k === "joined" ? undefined : v));

/** The last few results by what they were made from, so nothing is worked out twice. */
export class Kept<T> {
  private had = new Map<string, Promise<T>>();
  constructor(private most = 8) {}
  /** `make` asks its argument now and then whether to stop; a stopped result is not kept. */
  get(key: string, make: (cancelled: () => boolean) => Promise<T>, unwanted: () => boolean = () => false): Promise<T> {
    const old = this.had.get(key);
    this.had.delete(key);
    let cut = false;
    const r: Promise<T> = old ?? make(() => {
      if (!cut && unwanted()) { cut = true; drop(); }
      return cut;
    });
    const drop = () => { if (this.had.get(key) === r) this.had.delete(key); };
    if (!old) r.catch(drop);
    this.had.set(key, r);
    if (this.had.size > this.most) this.had.delete(this.had.keys().next().value!);
    return r;
  }
}
