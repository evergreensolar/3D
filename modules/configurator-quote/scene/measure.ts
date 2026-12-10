// Measures a structure's 3D model: the roof space it takes (width × depth) and the height of the panels above the
// roof at the low (front) edge and at the high (rear) edge. glTF is Y-up and in metres; models exported in mm or
// cm are detected by their size and scaled. Pure arithmetic over points so it can be unit-tested without WebGL.
import * as THREE from "three";

export interface StructureMeasure {
  /** Along the panel rows (the longer side, east–west). */
  widthM: number;
  /** Front to back (the slope direction). */
  depthM: number;
  /** Highest point at the low (front) edge, above the lowest point of the model (the roof). */
  heightFrontM: number;
  /** Highest point at the high (rear) edge. */
  heightRearM: number;
  /** Total height. */
  heightM: number;
  /** Unit the file seemed to be in. */
  unit: "m" | "cm" | "mm";
}

const r2 = (x: number) => Math.round(x * 100) / 100;

/** From world-space points (x, y up, z). `edge` is the share of the depth looked at for each edge (default 8%). */
export function measurePoints(pts: ArrayLike<number>, edge = 0.08, panelPts?: ArrayLike<number>): StructureMeasure | null {
  const n = Math.floor(pts.length / 3);
  if (n < 4) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pts[i * 3], y = pts[i * 3 + 1], z = pts[i * 3 + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const big = Math.max(x1 - x0, y1 - y0, z1 - z0);
  if (!(big > 0)) return null;
  // A rooftop structure is 1–60 m across: bigger numbers mean the file is in mm or cm.
  const unit: StructureMeasure["unit"] = big > 600 ? "mm" : big > 80 ? "cm" : "m";
  const k = unit === "mm" ? 0.001 : unit === "cm" ? 0.01 : 1;
  // Highest point in the slabs at both ends of an axis.
  const ends = (axis: 0 | 2, lo: number, hi: number) => {
    const w = (hi - lo) * edge;
    let a = -Infinity, b = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = pts[i * 3 + axis], y = pts[i * 3 + 1];
      if (v <= lo + w && y > a) a = y;
      if (v >= hi - w && y > b) b = y;
    }
    return [a - y0, b - y0] as const;
  };
  const ex = ends(0, x0, x1), ez = ends(2, z0, z1);
  // The slope runs along the axis whose two ends differ most in height; with no slope, the shorter side is the depth.
  const dx = Math.abs(ex[0] - ex[1]), dz = Math.abs(ez[0] - ez[1]);
  const depthIsX = Math.abs(dx - dz) > 0.02 * (y1 - y0) ? dx > dz : (x1 - x0) < (z1 - z0);
  let e: readonly [number, number] = depthIsX ? ex : ez;
  // Panel meshes named in the file: the lowest panel edge is the front height, the highest the rear.
  if (panelPts && panelPts.length >= 9) {
    let p0 = Infinity, p1 = -Infinity;
    for (let i = 1; i < panelPts.length; i += 3) { if (panelPts[i] < p0) p0 = panelPts[i]; if (panelPts[i] > p1) p1 = panelPts[i]; }
    e = [p0 - y0, p1 - y0];
  }
  return {
    widthM: r2((depthIsX ? z1 - z0 : x1 - x0) * k), depthM: r2((depthIsX ? x1 - x0 : z1 - z0) * k),
    heightFrontM: r2(Math.min(e[0], e[1]) * k), heightRearM: r2(Math.max(e[0], e[1]) * k), heightM: r2((y1 - y0) * k), unit,
  };
}

/** World-space vertex positions of every mesh (at most ~200k points, evenly sampled). */
const PANEL = /glass|panel|module|\bpv\b|solar|cell/i;
const isPanel = (m: THREE.Mesh) => PANEL.test(m.name) || PANEL.test(m.parent?.name ?? "") || [m.material].flat().some((x) => PANEL.test((x as THREE.Material | undefined)?.name ?? ""));

export function pointsOf(root: THREE.Object3D, max = 200_000, only?: (m: THREE.Mesh) => boolean): Float32Array {
  root.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  let total = 0;
  root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry?.attributes?.position && (!only || only(m))) { meshes.push(m); total += m.geometry.attributes.position.count; } });
  const step = Math.max(1, Math.ceil(total / max));
  const out: number[] = [];
  const v = new THREE.Vector3();
  for (const m of meshes) {
    const pos = m.geometry.attributes.position;
    for (let i = 0; i < pos.count; i += step) { v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld); out.push(v.x, v.y, v.z); }
  }
  return new Float32Array(out);
}

export const measureObject = (root: THREE.Object3D) => measurePoints(pointsOf(root), 0.08, pointsOf(root, 50_000, isPanel));
