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

export interface HeatMap {
  /** Grid: cell (i, j) has its centre at x0 + (i + 0.5)·size, z0 + (j + 0.5)·size. */
  x0: number; z0: number; size: number; nx: number; nz: number;
  /** Share of the year's direct sun lost, 0..1 (NaN = not on the roof). */
  loss: Float32Array;
  /** What casts most of the shade on each cell (index into names; -1 = nothing). */
  cause: Int16Array;
  names: string[];
  /** Height above the surface the map was made at (m). */
  at: number;
}

/** A day of the sun's year: the 21st of a month, its share, and the hours (IST) to look at. */
export interface SunDay { month: number; weight: number; hours: number[] }

const MAP_DAYS: SunDay[] = [1, 3, 5, 7, 9, 11, 12].map((month) => ({ month, weight: 1, hours: Array.from({ length: 11 }, (_, i) => 7 + i) }));

/**
 * Sun positions sampled: the 21st of every other month, every hour from 7:00 to 17:00 (IST). The shade-free area
 * (shade-area.ts) asks for its own days and a fixed year (the same positions whenever it is worked out), and for the
 * directions in a model whose own north is turned (`northOffsetDeg`; the studio always draws with north up).
 */
export function sunSamples(lat: number, lng: number, o: { year?: number; northOffsetDeg?: number; days?: SunDay[] } = {}) {
  const out: { dir: THREE.Vector3; w: number }[] = [];
  const y = o.year ?? new Date().getFullYear();
  for (const { month, weight, hours } of o.days ?? MAP_DAYS) {
    for (const h of hours) {
      const s = sunState(istDate(y, month, 21, h), lat, lng, o.northOffsetDeg ?? 0);
      if (!s.up || s.altitudeDeg < 3) continue;
      // direct sun on a level surface goes with the sine of the sun's height
      out.push({ dir: new THREE.Vector3(...s.direction).normalize(), w: weight * Math.sin((s.altitudeDeg * Math.PI) / 180) });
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
  const tally = new Float32Array(names.length);
  for (let j = 0; j < nz; j++) {
    if (j % 6 === 5) {
      await new Promise((r) => setTimeout(r, 0));
      if (opts.cancelled?.()) return null;
    }
    for (let i = 0; i < nx; i++) {
      const p: Pt = [b.x0 + (i + 0.5) * size, b.z0 + (j + 0.5) * size];
      if (!opts.inside(p)) continue;
      const y = opts.surface(p) + opts.at;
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
  return { x0: b.x0, z0: b.z0, size, nx, nz, loss, cause, names, at: opts.at };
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
