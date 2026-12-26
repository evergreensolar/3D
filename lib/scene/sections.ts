// Direct sun on every cell of a panel, for the electrical effect of shade (lib/energy/shadeloss.ts).
//
// The panel's glass is divided like a 144 half-cell module: 6 columns × 24 rows of cells, three bypass-diode strips of
// 2 columns, each strip in two halves of 24 cells in series (the halves are in parallel). Everything in the model
// between the panel and the sun is projected along the sun's direction onto a 18 × 48 grid of points on the glass (6 per
// cell, 6–7 cm apart), for seven points of the sun's disc (0.53° wide): a thin leg of a tower 20 m away is narrower than
// the sun seen from the panel, so it dims the cells instead of blacking them out, and no thin part falls between points.
//
// Out come, for one moment: `f`, the share of the glass that gets no direct sun, and `q` for each strip, the share of the
// beam its current loses. Cells in series carry the current of the weakest one, so a half loses what its most shaded cell
// loses; a strip is the mean of its two halves. `u` is how much more the strips lose in a module of full cells, where the
// strip is one row of cells in series and its darkest half counts alone.
import * as THREE from "three";
import { minAreaRect } from "./rect";
import type { Panel } from "./panels";
import { NEAR_SKIP_M, type ShadingEngine } from "./shading";

const NX = 18, NY = 48, N = NX * NY; // points across the short side / along the long side
const PER_X = 3, PER_Y = 2; // points per cell
const CELLS_X = NX / PER_X, CELLS_Y = NY / PER_Y;
/** Frame and cell-free edge of the glass, share of each side. */
const EDGE = 0.02;
/** Angular radius of the sun (0.265°), rad. */
const SUN_R = 0.00463;
/** Points of the sun's disc, equal areas: the middle and six around it. */
const DISC: [number, number][] = [[0, 0], ...Array.from({ length: 6 }, (_, k) => [0.76 * Math.cos((k * Math.PI) / 3), 0.76 * Math.sin((k * Math.PI) / 3)] as [number, number])];
/** Objects start this far above the glass (as the point-by-point ray test does). */
const LIFT = 0.02;
const EPS = 1e-9;

export interface SectionShade {
  /** Share of the glass without direct sun, 0..1. */
  f: number;
  /** Share of the direct sun each bypass strip's current loses, 0..1. */
  q: [number, number, number];
  /** Extra loss of the strips without parallel halves (full-cell module), share of q, 0..1: (darker halves ÷ means) − 1. */
  u: number;
}
export const CLEAR: SectionShade = Object.freeze({ f: 0, q: [0, 0, 0] as [number, number, number], u: 0 });

interface Frame { c: THREE.Vector3; n: THREE.Vector3; a: THREE.Vector3; b: THREE.Vector3; L: number; S: number }

/** The panel's rectangle: middle, the long side's (`a`) and the short side's (`b`) direction, half lengths of the cell area. */
function frameOf(p: Panel): Frame | null {
  const n = p.normal.clone().normalize();
  const u = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
  u.addScaledVector(n, -u.dot(n)).normalize();
  const w = new THREE.Vector3().crossVectors(n, u), v = new THREE.Vector3();
  const pts: [number, number][] = [];
  for (let i = 0; i + 2 < p.tris.length; i += 3) { v.set(p.tris[i], p.tris[i + 1], p.tris[i + 2]).sub(p.center); pts.push([v.dot(u), v.dot(w)]); }
  const r = minAreaRect(pts);
  if (!r) return null;
  const a = u.clone().multiplyScalar(r.ax[0]).addScaledVector(w, r.ax[1]);
  const b = u.clone().multiplyScalar(-r.ax[1]).addScaledVector(w, r.ax[0]);
  const c = p.center.clone().addScaledVector(u, r.c[0]).addScaledVector(w, r.c[1]);
  return { c, n, a, b, L: (r.long / 2) * (1 - 2 * EDGE), S: (r.short / 2) * (1 - 2 * EDGE) };
}

export class SectionShader {
  private readonly frames: (Frame | null)[];
  private readonly hit = new Uint8Array(N); // disc points that are covered, per grid point
  private readonly mark = new Int32Array(N); // last disc pass that covered the point
  private stamp = 0;
  private cand: number[] = []; // corner coordinates of the triangles in the way, 9 per triangle
  private candNo: number[] = []; // and their number in the model

  constructor(private readonly engine: ShadingEngine) {
    this.frames = engine.panels.map(frameOf);
  }

  /**
   * Shade on one panel with the sun in direction `d` (unit vector to the sun). `into`, when given, collects which
   * triangles of the model cast it (number in the model → share of the glass × `w`, the first one found per point).
   */
  shade(i: number, d: ArrayLike<number>, into?: { hits: Map<number, number>; w: number }): SectionShade {
    const fr = this.frames[i];
    if (!fr || d[1] <= 0) return CLEAR;
    const { c, n, a, b, L, S } = fr;
    const dn = d[0] * n.x + d[1] * n.y + d[2] * n.z;
    if (dn <= 0.01) return CLEAR; // the sun is behind the panel: no direct light to lose
    // u, v = where a point lands on the panel's plane when it is moved along the sun's ray; h = its height above it
    const proj = (dx: number, dy: number, dz: number) => {
      const k = dx * n.x + dy * n.y + dz * n.z, da = (dx * a.x + dy * a.y + dz * a.z) / k, db = (dx * b.x + dy * b.y + dz * b.z) / k;
      return [a.x - n.x * da, a.y - n.y * da, a.z - n.z * da, b.x - n.x * db, b.y - n.y * db, b.z - n.z * db];
    };
    const P = proj(d[0], d[1], d[2]);
    const hMin = LIFT + NEAR_SKIP_M * dn;
    // the sun's half-width on the panel for something at height h: h / dn away, stretched by the slant
    const pen = (SUN_R * 1.05) / (dn * dn);
    this.cand.length = 0; this.candNo.length = 0;
    const cand = this.cand, candNo = this.candNo;
    const lin = (box: THREE.Box3, x: number, y: number, z: number, max: boolean) =>
      (x * ((x > 0) === max ? box.max.x : box.min.x)) + (y * ((y > 0) === max ? box.max.y : box.min.y)) + (z * ((z > 0) === max ? box.max.z : box.min.z));
    const cu = P[0] * c.x + P[1] * c.y + P[2] * c.z, cv = P[3] * c.x + P[4] * c.y + P[5] * c.z, ch = n.x * c.x + n.y * c.y + n.z * c.z;
    this.engine.walk((box) => {
      const h = lin(box, n.x, n.y, n.z, true) - ch;
      if (h <= hMin) return false;
      const m = pen * h;
      return lin(box, P[0], P[1], P[2], true) - cu >= -L - m && lin(box, P[0], P[1], P[2], false) - cu <= L + m
        && lin(box, P[3], P[4], P[5], true) - cv >= -S - m && lin(box, P[3], P[4], P[5], false) - cv <= S + m;
    }, (pos, i0, i1, i2, no) => {
      let h = -Infinity, u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (const k of [i0, i1, i2]) {
        const x = pos[k], y = pos[k + 1], z = pos[k + 2];
        h = Math.max(h, n.x * x + n.y * y + n.z * z - ch);
        const u = P[0] * x + P[1] * y + P[2] * z - cu, v = P[3] * x + P[4] * y + P[5] * z - cv;
        u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
      }
      if (h <= hMin) return;
      const m = pen * h;
      if (u1 < -L - m || u0 > L + m || v1 < -S - m || v0 > S + m) return;
      for (const k of [i0, i1, i2]) cand.push(pos[k] - c.x, pos[k + 1] - c.y, pos[k + 2] - c.z);
      candNo.push(no);
    });
    if (!candNo.length) return CLEAR;

    const { hit, mark } = this;
    hit.fill(0);
    const by = into?.hits, share = into ? into.w / (N * DISC.length) : 0;
    // two directions across the sun's disc
    const t1 = new THREE.Vector3(0, 1, 0).cross(_d.set(d[0], d[1], d[2]));
    if (t1.lengthSq() < 1e-8) t1.set(1, 0, 0);
    t1.normalize();
    const t2 = new THREE.Vector3().crossVectors(_d, t1);
    const dU = (2 * L) / NY, dV = (2 * S) / NX;
    for (const [ox, oy] of DISC) {
      const x = ox * SUN_R, y = oy * SUN_R;
      const dx = d[0] + t1.x * x + t2.x * y, dy = d[1] + t1.y * x + t2.y * y, dz = d[2] + t1.z * x + t2.z * y;
      const Q = proj(dx, dy, dz);
      const st = ++this.stamp;
      let left = N;
      for (let t = 0; t < candNo.length && left > 0; t++) {
        const o = t * 9;
        // corner → grid coordinates (0 = along, 1 = across; point centres at whole numbers) and height above the glass (2)
        for (let j = 0; j < 9; j += 3) {
          const X = cand[o + j], Y = cand[o + j + 1], Z = cand[o + j + 2];
          G[j] = (Q[0] * X + Q[1] * Y + Q[2] * Z + L) / dU - 0.5; G[j + 1] = (Q[3] * X + Q[4] * Y + Q[5] * Z + S) / dV - 0.5; G[j + 2] = n.x * X + n.y * Y + n.z * Z;
        }
        const Au = G[0], Av = G[1], Ah = G[2], Bu = G[3], Bv = G[4], Cu = G[6], Cv = G[7];
        const det = (Bu - Au) * (Cv - Av) - (Cu - Au) * (Bv - Av);
        if (Math.abs(det) < 1e-9) continue; // edge-on
        const y0 = Math.max(0, Math.ceil(Math.min(Au, Bu, Cu))), y1 = Math.min(NY - 1, Math.floor(Math.max(Au, Bu, Cu)));
        const x0 = Math.max(0, Math.ceil(Math.min(Av, Bv, Cv))), x1 = Math.min(NX - 1, Math.floor(Math.max(Av, Bv, Cv)));
        if (y0 > y1 || x0 > x1) continue;
        // barycentric weights are linear over the grid
        const wbU = (Cv - Av) / det, wbV = -(Cu - Au) / det, wcU = -(Bv - Av) / det, wcV = (Bu - Au) / det;
        const mB = G[5] - Ah, mC = G[8] - Ah;
        for (let iy = y0; iy <= y1; iy++) {
          // the stretch of this row inside the triangle: b ≥ 0, c ≥ 0, b + c ≤ 1
          let lo = x0, hi = x1;
          const b0 = wbU * (iy - Au) - wbV * Av, c0 = wcU * (iy - Au) - wcV * Av;
          for (let e = 0; e < 3 && lo <= hi; e++) {
            const k0 = e === 0 ? b0 + EPS : e === 1 ? c0 + EPS : 1 + EPS - b0 - c0, k1 = e === 0 ? wbV : e === 1 ? wcV : -wbV - wcV;
            if (k1 > 1e-12) { const x = Math.ceil(-k0 / k1); if (x > lo) lo = x; }
            else if (k1 < -1e-12) { const x = Math.floor(-k0 / k1); if (x < hi) hi = x; }
            else if (k0 < 0) hi = -1;
          }
          for (let ix = lo; ix <= hi; ix++) {
            const k = iy * NX + ix;
            if (mark[k] === st) continue;
            if (Ah + (b0 + wbV * ix) * mB + (c0 + wcV * ix) * mC <= hMin) continue; // the panel's own frame, clamps
            mark[k] = st; hit[k]++; left--;
            if (by) by.set(candNo[t], (by.get(candNo[t]) ?? 0) + share);
          }
        }
      }
    }
    let sum = 0;
    for (let k = 0; k < N; k++) sum += hit[k];
    if (!sum) return CLEAR;
    const half = [0, 0, 0, 0, 0, 0];
    for (let cy = 0; cy < CELLS_Y; cy++) for (let cx = 0; cx < CELLS_X; cx++) {
      let s = 0;
      for (let y = 0; y < PER_Y; y++) for (let x = 0; x < PER_X; x++) s += hit[(cy * PER_Y + y) * NX + cx * PER_X + x];
      const g = (cx >> 1) * 2 + (cy < CELLS_Y / 2 ? 0 : 1);
      if (s > half[g]) half[g] = s;
    }
    const cell = PER_X * PER_Y * DISC.length;
    let mean = 0, dark = 0;
    for (let s = 0; s < 6; s += 2) { mean += (half[s] + half[s + 1]) / 2; dark += Math.max(half[s], half[s + 1]); }
    return { f: sum / (N * DISC.length), u: Math.min(1, dark / mean - 1), q: [0, 1, 2].map((s) => (half[s * 2] + half[s * 2 + 1]) / (2 * cell)) as [number, number, number] };
  }
}
const _d = new THREE.Vector3();
const G = new Float64Array(9);
