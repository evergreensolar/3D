// Shade heat map of the roof, before any panel is placed: for a grid of points over the roof (at the height the
// panels will stand), rays go towards the sun through the year and count how much of the year's direct sun each
// point loses to the parapet, tanks, trees, neighbouring buildings … (the same ray tracing as the shade check).
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { isHelper, pushMeshTriangles } from "./panels";
import { isSeeThrough } from "./shading";
import { sunState } from "./sun";
import { istDate } from "@/lib/time";
import type { Pt } from "@/lib/design/types";
import type { SurfaceHeight } from "./shade-area-result";

export interface HeatMap {
  /** Grid: cell (i, j) has its centre at x0 + (i + 0.5)·size, z0 + (j + 0.5)·size. */
  x0: number; z0: number; size: number; nx: number; nz: number;
  /** Share of the year's direct sun lost, 0..1 (NaN = not on the roof). */
  loss: Float32Array;
  /** What casts most of the shade on each cell (index into names; -1 = nothing). */
  cause: Int16Array;
  names: string[];
  /** Height above the surface the map was made at (m): the one of the roof with the most panels. */
  at: number;
  /** The lowest and the highest one, when its surfaces have different heights. */
  atRange?: [number, number];
}

/** The heights a map was made at, in words: `2.28 m`, or `0.10 m to 2.28 m` for several surfaces. */
export const heatHeightText = (h: Pick<HeatMap, "at" | "atRange">, fmt: (m: number) => string) =>
  h.atRange && fmt(h.atRange[0]) !== fmt(h.atRange[1]) ? `${fmt(h.atRange[0])} to ${fmt(h.atRange[1])}` : fmt(h.at);

/**
 * The height above the roof at any spot: that of the surface it lies on, as the shade-free area measures it (shade-area.ts).
 * A surface is known by a point on it and the slope there; a spot on none of them gets the first one's height.
 */
export function heightsOver(surfaces: SurfaceHeight[], slopeAt: (x: number, z: number) => { y: number; gx: number; gz: number } | null): (x: number, y: number, z: number) => number {
  if (surfaces.every((s) => s.atM === surfaces[0].atM)) return () => surfaces[0].atM;
  const known = surfaces.map((s) => { const g = slopeAt(s.at[0], s.at[2]); return { s, g: g && Math.abs(g.y - s.at[1]) < 0.5 ? g : { y: s.at[1], gx: 0, gz: 0 } }; });
  return (x, y, z) => {
    let best = surfaces[0], far = Infinity;
    for (const { s, g } of known) {
      const dx = x - s.at[0], dz = z - s.at[2], d = Math.hypot(dx, dz);
      if (d < far && Math.abs(y - g.y - g.gx * dx - g.gz * dz) < 0.2 + 0.02 * d) { far = d; best = s; }
    }
    return best.atM;
  };
}

/** Sun positions sampled: the 21st of every other month, every hour from 7:00 to 17:00 (IST). */
export function sunSamples(lat: number, lng: number) {
  const out: { dir: THREE.Vector3; w: number }[] = [];
  const y = new Date().getFullYear();
  for (const month of [1, 3, 5, 7, 9, 11, 12]) {
    for (let h = 7; h <= 17; h++) {
      const s = sunState(istDate(y, month, 21, h), lat, lng);
      if (!s.up || s.altitudeDeg < 3) continue;
      // direct sun on a level surface goes with the sine of the sun's height
      out.push({ dir: new THREE.Vector3(...s.direction).normalize(), w: Math.sin((s.altitudeDeg * Math.PI) / 180) });
    }
  }
  return out;
}

const pretty = (n: string) => (n || "").replace(/[_#]+/g, " ").replace(/\s+\d+$/, "").trim();

/**
 * Builds the map. `roots` cast the shade (the design without its panels, and the uploaded model); `inside` says
 * which points are on the roof; `surface` gives the height there. Yields to the page every few rows.
 */
export async function buildHeatMap(opts: {
  roots: THREE.Object3D[];
  bounds: { x0: number; z0: number; x1: number; z1: number };
  inside: (p: Pt) => boolean;
  surface: (p: Pt) => number;
  at: number;
  /** One height for each surface instead (heightsOver); `at` is then the main one. */
  heights?: SurfaceHeight[] | null;
  lat: number; lng: number;
  maxCells?: number;
  cancelled?: () => boolean;
}): Promise<HeatMap | null> {
  const { bounds: b } = opts;
  const area = Math.max(1, (b.x1 - b.x0) * (b.z1 - b.z0));
  const size = Math.max(0.35, Math.sqrt(area / (opts.maxCells ?? 2400)));
  const nx = Math.max(1, Math.ceil((b.x1 - b.x0) / size)), nz = Math.max(1, Math.ceil((b.z1 - b.z0) / size));
  // the shade casters, each triangle remembering which object it belongs to
  const tris: number[] = [];
  const triCause: number[] = [];
  const names: string[] = [];
  for (const root of opts.roots) {
    root.updateMatrixWorld(true);
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || isHelper(m) || !m.visible || isSeeThrough(m.material)) return;
      // named after its top-level part (Parapet, Tree, Water tank …)
      let top: THREE.Object3D = m;
      while (top.parent && top.parent !== root) top = top.parent;
      const name = root.userData?.heatName ?? (pretty(top.name) || "the model");
      let k = names.indexOf(name);
      if (k < 0) { k = names.length; names.push(name); }
      const before = tris.length;
      pushMeshTriangles(m, tris);
      for (let t = before; t < tris.length; t += 9) triCause.push(k);
    });
  }
  const loss = new Float32Array(nx * nz).fill(NaN);
  const cause = new Int16Array(nx * nz).fill(-1);
  const sun = sunSamples(opts.lat, opts.lng);
  const total = sun.reduce((t, s) => t + s.w, 0);
  if (!total) return null;
  let bvh: MeshBVH | null = null;
  if (tris.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(tris, 3));
    bvh = new MeshBVH(g);
  }
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3());
  const main = opts.heights?.length ? opts.heights[0].atM : opts.at, D = 0.25;
  const over = opts.heights?.length ? heightsOver(opts.heights, (x, z) => ({
    y: opts.surface([x, z]), gx: (opts.surface([x + D, z]) - opts.surface([x - D, z])) / (2 * D), gz: (opts.surface([x, z + D]) - opts.surface([x, z - D])) / (2 * D),
  })) : () => main;
  let least = Infinity, most = -Infinity;
  const tally = new Float32Array(names.length);
  for (let j = 0; j < nz; j++) {
    if (j % 6 === 5) {
      await new Promise((r) => setTimeout(r, 0));
      if (opts.cancelled?.()) return null;
    }
    for (let i = 0; i < nx; i++) {
      const p: Pt = [b.x0 + (i + 0.5) * size, b.z0 + (j + 0.5) * size];
      if (!opts.inside(p)) continue;
      const roof = opts.surface(p), up = over(p[0], roof, p[1]), y = roof + up;
      least = Math.min(least, up); most = Math.max(most, up);
      let lost = 0;
      tally.fill(0);
      if (bvh) for (const s of sun) {
        ray.origin.set(p[0], y, p[1]);
        ray.direction.copy(s.dir);
        const hit = bvh.raycastFirst(ray, THREE.DoubleSide, 0.01, 2000);
        if (hit) {
          lost += s.w;
          const c = triCause[hit.faceIndex ?? -1];
          if (c != null) tally[c] += s.w;
        }
      }
      const at = j * nx + i;
      loss[at] = lost / total;
      if (lost > 0) { let best = 0; for (let k = 1; k < tally.length; k++) if (tally[k] > tally[best]) best = k; cause[at] = best; }
    }
  }
  return { x0: b.x0, z0: b.z0, size, nx, nz, loss, cause, names, at: main, ...(least < most ? { atRange: [least, most] as [number, number] } : {}) };
}

/** The map's value at a point (NaN off the roof). */
export function heatAt(h: HeatMap, p: Pt): { loss: number; cause: string | null } {
  const i = Math.floor((p[0] - h.x0) / h.size), j = Math.floor((p[1] - h.z0) / h.size);
  if (i < 0 || j < 0 || i >= h.nx || j >= h.nz) return { loss: NaN, cause: null };
  const k = j * h.nx + i;
  return { loss: h.loss[k], cause: h.cause[k] >= 0 ? h.names[h.cause[k]] : null };
}

/** Colour of a shade loss: green (full sun) → yellow → orange → red (heavy shade). */
export function heatColor(loss: number): string {
  if (!(loss >= 0)) return "transparent";
  if (loss < 0.05) return "#22c55e";
  if (loss < 0.15) return "#facc15";
  if (loss < 0.3) return "#f97316";
  return "#dc2626";
}

/** What the colours mean, in the order of the legend. */
export const HEAT_LEGEND = [["#22c55e", "full sun"], ["#facc15", "5–15%"], ["#f97316", "15–30%"], ["#dc2626", "over 30%"]] as const;

/** A structure's shade: its panels that lose more than `limit` of the year's sun, and what shades them most. */
export function shadeOnPanels(h: HeatMap, centres: { key: string; p: Pt }[], limit = 0.15) {
  const bad: string[] = [];
  const by = new Map<string, number>();
  let sum = 0, n = 0;
  for (const c of centres) {
    const v = heatAt(h, c.p);
    if (!(v.loss >= 0)) continue;
    sum += v.loss; n++;
    if (v.loss > limit) { bad.push(c.key); if (v.cause) by.set(v.cause, (by.get(v.cause) ?? 0) + 1); }
  }
  return { bad, mean: n ? sum / n : 0, causes: [...by.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k) };
}
