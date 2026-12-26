// How much of the satellite map the Design Studio shows: a square piece around the site (like a snapshot), not the
// whole neighbourhood. It grows only when something is drawn near its edge.
import { photoAcross } from "@/lib/scene/sitePhoto";
import type { Design, Pt } from "./types";

/** Metres from the site to the edge of the map piece for a normal house (the same piece the saved site photo shows). */
export const MAP_HALF = photoAcross(null) / 2;
/** "Wider map": to find the building when the GPS point is off. A very big plant gets no more than this either. */
export const MAP_HALF_WIDE = 800;

type Drawn = Pick<Design, "building" | "blocks" | "obstacles" | "objects" | "sketch">;
type Extent = { x0: number; z0: number; x1: number; z1: number } | null;

/** How far from the site anything is drawn, metres (the larger of east–west and north–south). */
export function drawnReach(d: Drawn, extent?: Extent): number {
  let r = 0;
  const at = (x: number, z: number, more = 0) => { const v = Math.max(Math.abs(x), Math.abs(z)) + more; if (Number.isFinite(v) && v > r) r = v; };
  const pts = (o: Pt[]) => o.forEach((q) => at(q[0], q[1]));
  pts(d.building.outline);
  d.blocks.forEach((b) => at(b.x, b.z, 10));
  d.obstacles.forEach((o) => at(o.x, o.z, Math.max(o.w, o.d) / 2));
  (d.objects ?? []).forEach((o) => at(o.x, o.z, 5));
  d.sketch?.lines.forEach((l) => pts([l.a, l.b]));
  d.sketch?.solids.forEach((s) => pts(s.outline));
  if (extent) { at(extent.x0, extent.z0); at(extent.x1, extent.z1); }
  return r;
}

/** Metres from the site to each edge of the map shown: at least 80 m, else about 20 m beyond what is drawn. */
export const mapHalf = (d: Drawn, extent?: Extent) => Math.min(MAP_HALF_WIDE, Math.max(MAP_HALF, Math.ceil((drawnReach(d, extent) + 20) / 20) * 20));

/** The part of a map tile inside ±half (tile corner x, z and its size, metres); null when it is outside. u, v, w, h: that part of the picture, 0 … 1 from its top left. */
export function clipTile(t: { x: number; z: number; size: number }, half: number): { x: number; z: number; w: number; h: number; u: number; v: number; uw: number; vh: number } | null {
  const x0 = Math.max(t.x, -half), z0 = Math.max(t.z, -half), x1 = Math.min(t.x + t.size, half), z1 = Math.min(t.z + t.size, half);
  if (x1 - x0 < 1e-6 || z1 - z0 < 1e-6) return null;
  return { x: x0, z: z0, w: x1 - x0, h: z1 - z0, u: (x0 - t.x) / t.size, v: (z0 - t.z) / t.size, uw: (x1 - x0) / t.size, vh: (z1 - z0) / t.size };
}

/** Plan view: the smallest scale (px per metre) — the whole map piece with a little room around it. */
export const minPlanScale = (half: number, w: number, h: number) => Math.min(8, Math.max(0.2, Math.min(w, h) / (half * 2.3)));
