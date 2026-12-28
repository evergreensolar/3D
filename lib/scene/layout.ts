// Measures the installation from the model: panel tilt/direction and the height of the
// structure (clear height under the lower edge of the panels).
import * as THREE from "three";
import type { Panel } from "./panels";
import type { ShadingEngine } from "./shading";
import { cornersOf, surfacesUnder, tablesOf } from "./under-panels";
import { tiltAzimuth } from "@/lib/energy/model";
import { orientationGroups } from "@/lib/engineering/calc";
import { FLUSH_MAX_M } from "@/lib/engineering/bifacial";
export { FLUSH_MAX_M };

/**
 * How the mounting was measured. 2 = to the roof surface itself (under-panels.ts): before, a thin sheet close under the
 * panels was missed and the height of a tin shed's panels was taken down to the ground. Versions measured by an older
 * one are measured again (lib/processing/mount-heal.ts).
 */
export const LAYOUT_REV = 2;

/** Panels facing one way. */
export interface Facing { tiltDeg: number; azimuthDeg: number; panels: number }

export interface Layout {
  /** LAYOUT_REV it was measured with (missing: 1). */
  rev?: number;
  /** An older version whose mounting could not be measured again in the background: it is processed again when opened. */
  remeasure?: boolean;
  panelCount: number;
  /** Of all panels together; with more than one direction see `directions`. */
  tiltDeg: number;
  azimuthDeg: number;
  /** Each direction with its own tilt, most panels first. */
  directions?: Facing[];
  /** Clear height from the roof to the lower edge of the panels (m), median over panels. */
  structureHeightM: number | null;
  structureType: string;
  /** "structure" = raised mounting structure (front/back heights matter); "flush" = on the roof / tin shed. */
  mount?: "structure" | "flush" | null;
  /** Roof to the lower (front) edge and to the upper (back) edge of the panel tables, m (median over tables). */
  frontClearM?: number | null;
  backClearM?: number | null;
  /** Lowest–highest over all tables, when they differ. */
  frontRangeM?: [number, number] | null;
  backRangeM?: [number, number] | null;
  /** Panel tables (panels joined edge to edge on one structure). */
  tables?: number;
  /** Dimension lines for the 3D view: front and back height of one typical table. */
  heightMarks?: { a: [number, number, number]; b: [number, number, number]; label: string }[];
}

const pct = (arr: number[], p: number) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))];
};

/** The directions the panels face (tilt within 4°, facing within 12° is one direction), most panels first. */
export function panelDirections(normals: [number, number, number][], northOffsetDeg: number): Facing[] {
  return orientationGroups(normals, northOffsetDeg).groups
    .map((g) => ({ tiltDeg: g.tilt, azimuthDeg: g.azimuth, panels: g.count })).sort((a, b) => b.panels - a.panels);
}

export function measureLayout(panels: Panel[], engine: ShadingEngine, northOffsetDeg: number): Layout {
  if (!panels.length) return { rev: LAYOUT_REV, panelCount: 0, tiltDeg: 0, azimuthDeg: 0, structureHeightM: null, structureType: "No panels found" };
  const n = new THREE.Vector3();
  panels.forEach((p) => n.addScaledVector(p.normal, p.area));
  n.normalize();
  const { tilt, azimuth } = tiltAzimuth([n.x, n.y, n.z], northOffsetDeg);

  // lying on the roof or raised: from the same heights as each panel's own (panelHeights)
  const heights = panelHeights(panels, engine).filter((h): h is number => h !== null);
  const mid = heights.length ? median(heights) : null;
  const flush = mid !== null && mid < FLUSH_MAX_M;
  const t = tableHeights(panels, engine, flush);
  const front = t?.front ?? mid;
  const structureType = front === null ? "Not measured" : flush ? "Flush mount (on the roof / tin shed)" : front >= 1.0 ? "Elevated structure" : "Low-rise structure";
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const range = (a: number[] | undefined): [number, number] | null => (a && a.length > 1 && Math.max(...a) - Math.min(...a) >= 0.05 ? [r2(Math.min(...a)), r2(Math.max(...a))] : null);
  // heights of a raised structure only, up to 6 m: more is no structure's height
  const shown = t && !flush && t.back < 6 ? t : null;
  return {
    rev: LAYOUT_REV,
    panelCount: panels.length, tiltDeg: Math.round(tilt), azimuthDeg: Math.round(azimuth),
    directions: panelDirections(panels.map((p) => p.normal.toArray() as [number, number, number]), northOffsetDeg),
    structureHeightM: front === null ? null : Math.round(front * 10) / 10, structureType,
    mount: front === null ? null : flush ? "flush" : "structure",
    frontClearM: shown ? r2(shown.front) : null,
    backClearM: shown ? r2(shown.back) : null,
    frontRangeM: range(shown?.fronts),
    backRangeM: range(shown?.backs),
    tables: t?.tables ?? 0,
    heightMarks: shown?.marks ?? [],
  };
}

const median = (a: number[]) => pct(a, 0.5);

/**
 * Height of each panel's middle above the surface it is mounted on (roof, tin shed, ground): 0 when it touches it.
 * Rails, purlins, legs and cable trays below it are not that surface. null when nothing broad lies under it.
 */
export function panelHeights(panels: Panel[], engine: ShadingEngine): (number | null)[] {
  const under = surfacesUnder(engine);
  return panels.map((p) => { const u = under[engine.panels.indexOf(p)]; return u ? Math.round(u.h * 100) / 100 : null; });
}

/**
 * Groups panels into tables (same direction, touching edge to edge) and measures, for each table, the height of its
 * lower (front) and upper (back) edge above the surface under the panels there. On a site with both, `flush` tells which
 * tables count: those lying on the roof or the raised ones.
 */
function tableHeights(panels: Panel[], engine: ShadingEngine, flush: boolean) {
  const under = surfacesUnder(engine), at = panels.map((p) => engine.panels.indexOf(p));
  const pts = panels.map(cornersOf), groups = tablesOf(panels, pts);
  type V3 = [number, number, number];
  const fronts: number[] = [], backs: number[] = [];
  let best: { size: number; marks: { a: V3; b: V3; label: string }[] } | null = null;
  for (const idx of groups) {
    const mids = idx.map((i) => under[at[i]]?.h).filter((h): h is number => h !== undefined);
    if (!mids.length || median(mids) < FLUSH_MAX_M !== flush) continue;
    const n = panels[idx[0]].normal;
    const nh = new THREE.Vector3(n.x, 0, n.z);
    const flat = nh.length() < 0.035; // < 2° tilt: front and back are the same height
    if (flat) nh.set(0, 0, 1); else nh.normalize();
    const all = idx.flatMap((i) => pts[i].map((v) => ({ v, i, d: v.x * nh.x + v.z * nh.z })));
    const pMax = Math.max(...all.map((x) => x.d)), pMin = Math.min(...all.map((x) => x.d));
    const edge = (front: boolean) => {
      const reads: { h: number; at: THREE.Vector3; roof: THREE.Vector3 }[] = [];
      for (const { v, i, d } of all) {
        if (front ? d < pMax - 0.06 : d > pMin + 0.06) continue;
        const u = under[at[i]], c = panels[i].center;
        if (!u) continue;
        // square to the surface, as the panels' own heights
        const l2 = 1 + u.gx * u.gx + u.gz * u.gz, up = Math.max(0, v.y - (u.y + u.gx * (v.x - c.x) + u.gz * (v.z - c.z))) / l2;
        reads.push({ h: up * Math.sqrt(l2), at: v, roof: new THREE.Vector3(v.x + u.gx * up, v.y - up, v.z + u.gz * up) });
      }
      if (!reads.length) return null;
      reads.sort((a, b) => a.h - b.h);
      return reads[Math.min(reads.length - 1, Math.floor(reads.length * 0.75))]; // over a tank or a deck it is less
    };
    const f = edge(true), b = flat ? f : edge(false);
    if (!f || !b) continue;
    fronts.push(f.h); backs.push(b.h);
    if (!best || idx.length > best.size) {
      const v = (x: THREE.Vector3): V3 => [x.x, x.y, x.z];
      best = { size: idx.length, marks: flat ? [{ a: v(f.at), b: v(f.roof), label: "Height" }] : [{ a: v(f.at), b: v(f.roof), label: "Front" }, { a: v(b.at), b: v(b.roof), label: "Back" }] };
    }
  }
  if (!fronts.length) return null;
  return { front: median(fronts), back: median(backs), fronts, backs, tables: groups.length, marks: best?.marks ?? [] };
}
