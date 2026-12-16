// Measures the installation from the model: panel tilt/direction and the height of the
// structure (clear height under the lower edge of the panels).
import * as THREE from "three";
import type { Panel } from "./panels";
import type { ShadingEngine } from "./shading";
import { tiltAzimuth } from "@/lib/energy/model";
export { FLUSH_MAX_M } from "@/lib/engineering/bifacial";

export interface Layout {
  panelCount: number;
  tiltDeg: number;
  azimuthDeg: number;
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

export function measureLayout(panels: Panel[], engine: ShadingEngine, northOffsetDeg: number): Layout {
  if (!panels.length) return { panelCount: 0, tiltDeg: 0, azimuthDeg: 0, structureHeightM: null, structureType: "No panels found" };
  const n = new THREE.Vector3();
  panels.forEach((p) => n.addScaledVector(p.normal, p.area));
  n.normalize();
  const { tilt, azimuth } = tiltAzimuth([n.x, n.y, n.z], northOffsetDeg);

  const down = new THREE.Vector3(0, -1, 0);
  const o = new THREE.Vector3();
  const perPanel: number[] = [];
  for (const p of panels) {
    const d: number[] = [];
    for (let s = 0; s < p.samples.length / 3; s++) {
      // start 10 cm under the glass so the panel's own frame is not hit
      o.set(p.samples[s * 3], p.samples[s * 3 + 1] - 0.1, p.samples[s * 3 + 2]);
      const dist = engine.distanceTo(o, down, 0.25, 60);
      if (dist !== null) d.push(dist + 0.1);
    }
    if (d.length >= 4) perPanel.push(pct(d, 0.1)); // lower-edge clearance of this panel
  }
  const h = perPanel.length ? Math.round(pct(perPanel, 0.5) * 10) / 10 : null;
  const t = tableHeights(panels, engine);
  const front = t?.front ?? h;
  const flush = front !== null && front < 0.35;
  const structureType = front === null ? "Not measured" : flush ? "Flush mount (on the roof / tin shed)" : front >= 1.0 ? "Elevated structure" : "Low-rise structure";
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const range = (a: number[] | undefined): [number, number] | null => (a && a.length > 1 && Math.max(...a) - Math.min(...a) >= 0.05 ? [r2(Math.min(...a)), r2(Math.max(...a))] : null);
  return {
    panelCount: panels.length, tiltDeg: Math.round(tilt), azimuthDeg: Math.round(azimuth),
    structureHeightM: front === null ? null : Math.round(front * 10) / 10, structureType,
    mount: front === null ? null : flush ? "flush" : "structure",
    frontClearM: t && !flush ? r2(t.front) : null,
    backClearM: t && !flush ? r2(t.back) : null,
    frontRangeM: t && !flush ? range(t.fronts) : null,
    backRangeM: t && !flush ? range(t.backs) : null,
    tables: t?.tables ?? 0,
    heightMarks: t && !flush ? t.marks : [],
  };
}

const median = (a: number[]) => pct(a, 0.5);

/**
 * Height of each panel above whatever is under it (roof, tin shed, ground): the median of straight-down rays
 * from the panel's sample points, i.e. roughly the height of the panel's middle. A rail or purlin right under a
 * few samples does not move the median. null when too few rays hit anything.
 */
export function panelHeights(panels: Panel[], engine: ShadingEngine): (number | null)[] {
  const down = new THREE.Vector3(0, -1, 0);
  const o = new THREE.Vector3();
  return panels.map((p) => {
    const d: number[] = [];
    for (let s = 0; s < p.samples.length / 3; s++) {
      o.set(p.samples[s * 3], p.samples[s * 3 + 1] - 0.1, p.samples[s * 3 + 2]);
      const dist = engine.distanceTo(o, down, 0.25, 60);
      if (dist !== null) d.push(dist + 0.1);
    }
    return d.length >= 4 ? Math.round(median(d) * 100) / 100 : null;
  });
}

/**
 * Groups panels into tables (same direction, touching edge to edge) and measures, for each table, the height
 * of its lower (front) and upper (back) edge above the roof. Rays go straight down from points just inside each
 * edge; a structure member under some of them gives a short hit, so the higher readings are used.
 */
function tableHeights(panels: Panel[], engine: ShadingEngine) {
  // unique corner points of each panel's top surface
  const pts = panels.map((p) => {
    const out: THREE.Vector3[] = [];
    for (let i = 0; i + 2 < p.tris.length; i += 3) {
      const v = new THREE.Vector3(p.tris[i], p.tris[i + 1], p.tris[i + 2]);
      if (!out.some((q) => q.distanceToSquared(v) < 1e-4)) out.push(v);
    }
    return out;
  });
  const boxes = pts.map((ps) => new THREE.Box3().setFromPoints(ps).expandByScalar(0.15));
  // union-find: same direction and corners within 25 cm
  const parent = panels.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < panels.length; i++) {
    for (let j = i + 1; j < panels.length; j++) {
      if (panels[i].normal.dot(panels[j].normal) < 0.995 || !boxes[i].intersectsBox(boxes[j])) continue;
      if (pts[i].some((a) => pts[j].some((b) => a.distanceTo(b) < 0.25))) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, number[]>();
  panels.forEach((_, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), i]); });

  const down = new THREE.Vector3(0, -1, 0);
  const fronts: number[] = [], backs: number[] = [];
  let best: { size: number; marks: { a: [number, number, number]; b: [number, number, number]; label: string }[] } | null = null;
  for (const idx of groups.values()) {
    const n = panels[idx[0]].normal;
    const nh = new THREE.Vector3(n.x, 0, n.z);
    const flat = nh.length() < 0.035; // < 2° tilt: front and back are the same height
    if (flat) nh.set(0, 0, 1); else nh.normalize();
    const all = idx.flatMap((i) => pts[i]);
    const proj = all.map((v) => v.x * nh.x + v.z * nh.z);
    const pMax = Math.max(...proj), pMin = Math.min(...proj);
    const centre = all.reduce((c, v) => c.add(v), new THREE.Vector3()).multiplyScalar(1 / all.length);
    // height above the roof of one edge: points along the edge, moved 8 cm inwards
    const edge = (front: boolean) => {
      const edgePts = all.filter((_, k) => (front ? proj[k] >= pMax - 0.06 : proj[k] <= pMin + 0.06));
      // also mid-points between edge corners, for more rays along long tables
      const sample: THREE.Vector3[] = [...edgePts];
      for (let a = 0; a < edgePts.length; a++) for (let b = a + 1; b < edgePts.length; b++) if (edgePts[a].distanceTo(edgePts[b]) < 2.6) sample.push(edgePts[a].clone().lerp(edgePts[b], 0.5));
      const reads: { h: number; at: THREE.Vector3; roof: THREE.Vector3 }[] = [];
      for (const e of sample) {
        const inward = new THREE.Vector3(centre.x - e.x, 0, centre.z - e.z);
        if (inward.lengthSq() < 1e-6) continue;
        // move inwards along the slope and across, so the ray starts under the glass, not the frame edge
        const slope = nh.clone().multiplyScalar(front ? -0.08 : 0.08);
        const across = inward.clone().sub(nh.clone().multiplyScalar(inward.dot(nh)));
        const p = e.clone().add(slope).add(across.lengthSq() > 0.01 ? across.normalize().multiplyScalar(0.08) : new THREE.Vector3());
        p.y = e.y + (front ? 1 : -1) * 0.08 * Math.tan(Math.acos(Math.min(1, n.y))); // stay on the glass plane
        const o = p.clone(); o.y -= 0.06;
        const d = engine.distanceTo(o, down, 0.005, 8);
        if (d === null) continue;
        const roofY = o.y - d;
        const hgt = e.y - roofY;
        if (hgt > 0 && hgt < 6) reads.push({ h: hgt, at: e, roof: new THREE.Vector3(e.x, roofY, e.z) });
      }
      if (!reads.length) return null;
      reads.sort((a, b) => a.h - b.h);
      return reads[Math.min(reads.length - 1, Math.floor(reads.length * 0.75))]; // structure members give short hits
    };
    const f = edge(true), b = flat ? f : edge(false);
    if (!f || !b) continue;
    fronts.push(f.h); backs.push(b.h);
    if (!best || idx.length > best.size) {
      const v = (x: THREE.Vector3): [number, number, number] => [x.x, x.y, x.z];
      best = { size: idx.length, marks: flat ? [{ a: v(f.at), b: v(f.roof), label: "Height" }] : [{ a: v(f.at), b: v(f.roof), label: "Front" }, { a: v(b.at), b: v(b.roof), label: "Back" }] };
    }
  }
  if (!fronts.length) return null;
  return { front: median(fronts), back: median(backs), fronts, backs, tables: groups.size, marks: best?.marks ?? [] };
}
