// Shade heat map of a finished or uploaded model, with no roof outline to go by: it finds the roof itself. Used by
// "Heat map" in the design viewer (customer and team) and by the Design Studio for an uploaded model.
//  1. The surfaces: rays straight down on a grid, past panels, plants, pipes, beams and parapets, to the first surface
//     that goes on for about 70 cm around the spot. It is judged by what lies around the spot, not by the size of the
//     triangles: profiled sheets, tiles with joints and finely divided roofs are surfaces too.
//  2. The ground: broad surfaces with nothing deep under them, from which what stands beside them rises. The building
//     is what stands more than 2 m above the nearest piece of it, here the one the panels are on (all of it when there
//     are none); plants that stand on the ground get the ground around the panels.
//  3. The shade: from each spot, at the height of the panels, rays go to the sun through the year. Everything casts
//     shade except the panels and what carries them (what matters is where panels can stand). The panels are coloured
//     too, each spot on them on its own surface; there the other rows of panels do count.
import * as THREE from "three";
import { sunState, SIM_YEAR } from "./sun";
import { istDate } from "@/lib/time";
import { minAreaRect } from "./rect";
import { heatColor, heightsOver, type HeatMap } from "./heatmap";
import type { SurfaceHeight } from "./shade-area-result";
import { NEAR_SKIP_M, type ShadingEngine } from "./shading";
import type { Panel } from "./panels";

export interface RoofHeat extends HeatMap {
  /** Height of the surface at each cell's middle, and how it rises to the east (+x) and south (+z), m per m. */
  y: Float32Array; gx: Float32Array; gz: Float32Array;
  /** The panels' own surface: four corners (12 floats) and the loss of each piece. */
  panels: { quads: Float32Array; loss: Float32Array } | null;
  /** A wide level all around the house may be its raised plot: it is not coloured, and the page says so. */
  landLeftOut?: boolean;
}

/** One line for the page when a part is not coloured because the program cannot be sure. */
export const LAND_LEFT_OUT = "The wide level around the house may be land: not coloured.";

export const isRoofHeat = (h: HeatMap | null | undefined): h is RoofHeat => !!h && "gx" in h;

/** The 21st of a month stands for the month and its mirror image (January also for November); every hour, by turns on the half hour. */
function yearSuns(lat: number, lng: number, northOffsetDeg: number) {
  const out: { dir: THREE.Vector3; w: number }[] = [];
  [12, 1, 2, 3, 4, 5, 6].forEach((month, i) => {
    for (let h = 5 + (i % 2) / 2; h < 20; h++) {
      const s = sunState(istDate(SIM_YEAR, month, 21, h), lat, lng, northOffsetDeg);
      if (s.up && s.altitudeDeg >= 2) out.push({ dir: new THREE.Vector3(...s.direction).normalize(), w: month === 12 || month === 6 ? 1 : 2 });
    }
  });
  return out;
}

const PLANT = /(^|[^a-z])(trees?|leaf|leaves|foliage|palms?|bush(es)?|shrubs?|hedges?)(?![a-z])/i;
/** A plant by its own name or its groups' names, up to a group with a building in it ("Palm Court"). */
const namedPlant = (mesh: THREE.Object3D, built: Set<THREE.Object3D>) => {
  for (let o: THREE.Object3D | null = mesh; o && (o === mesh || !built.has(o)); o = o.parent) if (PLANT.test(o.name.replace(/([a-z])([A-Z])/g, "$1 $2"))) return true;
  return false;
};

/** Upward normal of a triangle into `n`; returns its area (0 or NaN: nothing to see). */
function facing(t: ArrayLike<number>, tri: number, n: THREE.Vector3): number {
  const o = tri * 9;
  const ax = t[o + 3] - t[o], ay = t[o + 4] - t[o + 1], az = t[o + 5] - t[o + 2], bx = t[o + 6] - t[o], by = t[o + 7] - t[o + 1], bz = t[o + 8] - t[o + 2];
  n.set(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
  const len = n.length();
  if (len > 0) n.multiplyScalar((n.y < 0 ? -1 : 1) / len); // SketchUp faces can be turned the wrong way round
  return len / 2;
}

/**
 * A crown or a ball by its shape: faces that lean to all sides of the compass, a good part of them steeper than any
 * roof without being walls. A roof leans to two or four sides; the webs of a profiled sheet are steep, but to two sides.
 * A drone scan with its trees in one mesh leans to all sides too, but much of it lies at one height: the ground or a roof.
 */
function isRound(t: ArrayLike<number>, from: number, to: number): boolean {
  const n = new THREE.Vector3(), sides = new Float64Array(8), every = Math.max(1, Math.floor((to - from) / 5000));
  const levels = new Map<number, number>(); // m² of rather flat faces in every 25 cm of height
  let all = 0, steep = 0;
  for (let k = from; k < to; k += every) {
    const a = facing(t, k, n);
    if (!(a > 0)) continue;
    all += a;
    if (n.y > 0.7) { const l = Math.floor(t[k * 9 + 1] * 4); levels.set(l, (levels.get(l) ?? 0) + a); }
    if (n.y < 0.05 || n.y > 0.85) continue;
    if (n.y < 0.5) steep += a;
    sides[Math.round((Math.atan2(n.z, n.x) / Math.PI) * 4 + 8) % 8] += a;
  }
  if (steep <= all * 0.15 || sides.filter((a) => a > all * 0.03).length < 6) return false;
  for (const [l, a] of levels) { const flat = a + (levels.get(l + 1) ?? 0); if (flat > all * 0.3 && flat * every > 100) return false; }
  return true;
}

/** What stands this much above the ground around it is a building (or stands on one), m. */
const RAISED = 2;
/** The smallest house, m² (less: a stair room, a pump house), and the smallest piece of ground that says how high the ground is. */
const HOUSE = 35, GROUND = 25;

/** A mesh as the search for the site sees it. `walled`: it has walls as high as a storey; `roofed`: enough flat or sloping faces for a house; `solar`: it is a panel. */
export interface Bulk { box: THREE.Box3; walled: () => boolean; roofed: () => boolean; solar?: boolean }

/** Has this list of triangles walls (upright faces over 2.2 m high) of more than `enough` m² together? */
export function hasWalls(t: ArrayLike<number>, from = 0, to = t.length / 9, enough = 20): boolean {
  const n = new THREE.Vector3();
  let sum = 0;
  for (let k = from; k < to; k++) {
    const a = t[k * 9 + 1], b = t[k * 9 + 4], c = t[k * 9 + 7];
    if (Math.max(a, b, c) - Math.min(a, b, c) < 2.2) continue;
    const m2 = facing(t, k, n);
    if (n.y < 0.1 && (sum += m2) > enough) return true;
  }
  return false;
}

/** Has this list of triangles faces that are no walls of more than the smallest house together? (The rails under the panels have not.) */
export function hasRoof(t: ArrayLike<number>, from = 0, to = t.length / 9): boolean {
  const n = new THREE.Vector3();
  let sum = 0;
  for (let k = from; k < to; k++) { const m2 = facing(t, k, n); if (n.y > 0.5 && (sum += m2) > HOUSE) return true; }
  return false;
}

/**
 * Land drawn with a thickness: a solid block, or terrain with a skirt and a floor. It looks like a factory hall, wide and
 * low with upright sides, so it is told by three things together: it is very low for its width (a hall 60 m wide is higher
 * than 3.6 m), something as large as a house stands on it (on a hall: a stair room, a tank), and there is no wider land
 * under it.
 */
export function landOf(meshes: Bulk[]): Set<Bulk> {
  const out = new Set<Bulk>();
  /** The part of a's plan that b covers, m². */
  const shared = (a: THREE.Box3, b: THREE.Box3) => Math.max(0, Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x)) * Math.max(0, Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z));
  for (const m of meshes) {
    const a = m.box, w = a.max.x - a.min.x, d = a.max.z - a.min.z, low = Math.min(w, d) * 0.06;
    if (m.solar || Math.min(w, d) < 20 || a.max.y - a.min.y > low) continue;
    const others = meshes.filter((o) => o !== m && shared(a, o.box) > 0);
    // a sheet: its thickness goes down to what lies under it, for a roof its walls and its floor
    const foot = a.max.y - a.min.y > RAISED ? a.min.y : others.reduce((y, o) => Math.min(y, o.box.min.y), a.min.y);
    if (a.max.y - foot > low) continue;
    const wider = (b: THREE.Box3) => b.min.y + b.max.y < a.min.y + a.max.y && shared(a, b) > (w * d) / 2 && Math.max(a.min.x - b.min.x, b.max.x - a.max.x, a.min.z - b.min.z, b.max.z - a.max.z) > 3;
    if (others.some((o) => wider(o.box))) continue;
    const house = (o: Bulk) => { const m2 = shared(a, o.box); return !o.solar && o.box.max.y > a.max.y + RAISED && o.box.min.y > foot + 0.5 && m2 > HOUSE && m2 < (w * d) / 2 && o.roofed(); };
    if (others.some(house)) out.add(m);
  }
  return out;
}

/** How far under the top of land its skirt and its floor can reach, m. */
const DOWN = new THREE.Vector3(0, 20, 0);

/**
 * The building and what stands around it, without the wide land it stands on (a SketchUp location picture can be
 * hundreds of metres wide). Land is a wide, rather flat mesh without walls in the lower half of the rest: a factory hall
 * is wide and flat too, but has walls, and its roof, when that is a mesh of its own, lies on top of them. Land drawn as a
 * solid block has walls too: see `landOf`.
 */
export function siteOf(meshes: Bulk[]): THREE.Box3 {
  const out = new THREE.Box3(), size = new THREE.Vector3(), land: THREE.Box3[] = [], solid = landOf(meshes);
  /** Land drawn with a thickness, or a skirt or floor of it. */
  const ofLand = (m: Bulk) => { for (const l of solid) if (l === m || (m.box.max.y <= l.box.max.y && l.box.clone().expandByScalar(0.1).expandByVector(DOWN).containsBox(m.box))) return true; return false; };
  for (const m of meshes) {
    m.box.getSize(size);
    const wide = Math.max(size.x, size.z);
    if (wide <= 60 || size.y >= wide * 0.3) out.union(m.box);
    else if (ofLand(m)) continue;
    else if (m.walled()) out.union(m.box);
    else land.push(m.box);
  }
  const middle = out.isEmpty() ? -Infinity : (out.min.y + out.max.y) / 2;
  for (const b of land) if ((b.min.y + b.max.y) / 2 > middle) out.union(b);
  return out;
}

type Rect = ReturnType<typeof rectOf>;
/** Panels by 3 m squares, so a model with many panels and many triangles stays quick. */
function panelIndex(rects: Rect[], side: number, deep: (i: number) => number) {
  const S = 3, cell = new Map<number, number[]>(), d = new THREE.Vector3(), box = new THREE.Box2();
  const key = (x: number, z: number) => Math.floor(x / S) * 1e7 + Math.floor(z / S);
  rects.forEach((r, i) => {
    const reach = Math.hypot(r.w / 2 + side, r.h / 2 + side) + deep(i) * 0.9;
    box.expandByPoint(new THREE.Vector2(r.c.x - reach, r.c.z - reach)).expandByPoint(new THREE.Vector2(r.c.x + reach, r.c.z + reach));
    for (let x = r.c.x - reach; x < r.c.x + reach + S; x += S) for (let z = r.c.z - reach; z < r.c.z + reach + S; z += S) {
      const k = key(x, z), l = cell.get(k);
      if (l) l.push(i); else cell.set(k, [i]);
    }
  });
  /** Is a point within `side` m of a panel's edge, at most 15 cm above its plane and at most `deep` (or `most`) below it? */
  return (x: number, y: number, z: number, most = Infinity) => {
    if (!(x >= box.min.x && x <= box.max.x && z >= box.min.y && z <= box.max.y)) return false;
    return !!cell.get(key(x, z))?.some((i) => {
      const r = rects[i];
      d.set(x - r.c.x, y - r.c.y, z - r.c.z);
      const h = d.dot(r.n);
      return h < 0.15 && h > -Math.min(most, deep(i)) && Math.abs(d.dot(r.u)) < r.w / 2 + side && Math.abs(d.dot(r.v)) < r.h / 2 + side;
    });
  };
}

/** A panel's top surface as a rectangle: its middle, its two directions and sizes. */
function rectOf(p: Panel): { c: THREE.Vector3; n: THREE.Vector3; u: THREE.Vector3; v: THREE.Vector3; w: number; h: number } {
  const e = new THREE.Vector3(1, 0, 0).addScaledVector(p.normal, -p.normal.x).normalize();
  const f = new THREE.Vector3().crossVectors(p.normal, e).normalize();
  const pts: [number, number][] = [], q = new THREE.Vector3();
  for (let i = 0; i < p.tris.length; i += 3) { q.set(p.tris[i], p.tris[i + 1], p.tris[i + 2]).sub(p.center); pts.push([q.dot(e), q.dot(f)]); }
  const r = minAreaRect(pts);
  const [cu, su] = r ? r.ax : [1, 0];
  const u = e.clone().multiplyScalar(cu).addScaledVector(f, su), v = e.clone().multiplyScalar(-su).addScaledVector(f, cu);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [a, b] of pts) { const x = a * cu + b * su, y = -a * su + b * cu; u0 = Math.min(u0, x); u1 = Math.max(u1, x); v0 = Math.min(v0, y); v1 = Math.max(v1, y); }
  return { c: p.center.clone().addScaledVector(u, (u0 + u1) / 2).addScaledVector(v, (v0 + v1) / 2), n: p.normal, u, v, w: u1 - u0, h: v1 - v0 };
}

/** Each spot with the ones around it on the same surface: leaves let the sun through here and there, which would leave the map speckled. In big cells (m) the ones around are far off, and count for less. */
function soften(v: Float32Array, nx: number, size: number, same: (a: number, b: number) => boolean): Float32Array {
  const out = new Float32Array(v), nz = v.length / nx, weight = Math.min(1, (0.3 / size) ** 4);
  for (let k = 0; k < v.length; k++) {
    if (!(v[k] >= 0)) continue;
    const i = k % nx, j = (k - i) / nx;
    let sum = 0, n = 0;
    for (let b = Math.max(0, j - 1); b <= Math.min(nz - 1, j + 1); b++) for (let a = Math.max(0, i - 1); a <= Math.min(nx - 1, i + 1); a++) {
      const q = b * nx + a, w = q === k ? 1 : weight;
      if (v[q] >= 0 && same(k, q)) { sum += w * v[q]; n += w; }
    }
    out[k] = sum / n;
  }
  return out;
}

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

/** A spot on a surface: its height, and how it rises to the east (+x) and south (+z), m per m. */
interface Spot { y: number; gx: number; gz: number }

/** How far around a spot a surface is looked at, and how far from flat it may be there (the profile of a sheet, the waves of tiles), m. */
const AROUND = 0.4, FLAT = 0.09;
const RING = Array.from({ length: 8 }, (_, i) => [AROUND * Math.cos((i + 0.5) * Math.PI / 4), AROUND * Math.sin((i + 0.5) * Math.PI / 4)]);
/** Steeper than 60° is a wall. */
const STEEPEST = 1.75;

/**
 * Looks for surfaces straight below a spot, past the triangles marked in `past`. What counts is what lies around the
 * spot, not the size of the triangles: a tiled roof has thousands of small ones, a leaf or a pipe can be a large one.
 */
function finder(engine: ShadingEngine, past: Uint8Array) {
  const t = engine.triangles, n = new THREE.Vector3(), ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  const below = (x: number, z: number, from: number, to: number) => { ray.origin.set(x, from, z); return engine.castRay(ray, from - to, past); };
  const height = new Float64Array(8);

  /** The flat piece around a spot (seen from its height): a plane through most of what lies within 40 cm of it. The heights found stay in `height`. */
  const flatPiece = (x: number, y: number, z: number): Spot | null => {
    const pts: [number, number, number][] = [[0, 0, y]];
    RING.forEach(([dx, dz], i) => {
      const h = below(x + dx, z + dz, y + 0.8, y - 0.8);
      height[i] = h ? y + 0.8 - h.distance : NaN;
      if (h) pts.push([dx, dz, height[i]]);
    });
    // five of the eight must lie in it: a beam, a parapet or a step is narrower than that. The others can be a pipe, or past the edge
    while (pts.length >= 6) {
      const m = pts.length;
      let mx = 0, mz = 0, my = 0, xx = 0, xz = 0, zz = 0, xy = 0, zy = 0;
      for (const [a, b, c] of pts) { mx += a / m; mz += b / m; my += c / m; }
      for (const [a, b, c] of pts) { xx += (a - mx) ** 2; xz += (a - mx) * (b - mz); zz += (b - mz) ** 2; xy += (a - mx) * (c - my); zy += (b - mz) * (c - my); }
      const det = xx * zz - xz * xz;
      if (det < 1e-6) return null;
      const gx = (xy * zz - zy * xz) / det, gz = (zy * xx - xy * xz) / det, y0 = my - gx * mx - gz * mz;
      let worst = 0, off = FLAT;
      pts.forEach(([a, b, c], i) => { const d = Math.abs(c - y0 - gx * a - gz * b); if (d > off) { off = d; worst = i + 1; } });
      if (!worst) return Math.hypot(gx, gz) < STEEPEST ? { y: y0, gx, gz } : null;
      if (worst === 1) return null; // the spot itself sticks out
      pts.splice(worst - 1, 1);
    }
    return null;
  };

  /** Does the triangle reach 40 cm around the spot by itself? */
  const wideFace = (tri: number, x: number, z: number) => {
    const o = tri * 9;
    for (let a = 0; a < 9; a += 3) {
      const b = (a + 3) % 9, ex = t[o + b] - t[o + a], ez = t[o + b + 2] - t[o + a + 2];
      if (Math.abs(ex * (z - t[o + a + 2]) - ez * (x - t[o + a])) < AROUND * Math.hypot(ex, ez)) return false;
    }
    return true;
  };

  /** The first real surface below a height: not a pipe, a beam, a parapet or anything else less than about 70 cm wide. */
  const surface = (x: number, z: number, from: number, to: number): Spot | null => {
    for (let i = 0; i < 60; i++) {
      const hit = below(x, z, from, to);
      if (!hit) return null;
      const y = from - hit.distance;
      facing(t, hit.tri, n);
      if (n.y > 0.5 && wideFace(hit.tri, x, z)) return { y, gx: -n.x / n.y, gz: -n.z / n.y };
      const flat = flatPiece(x, y, z);
      if (flat) return flat;
      // at its edge, or on a ridge: a flat piece right beside the spot runs into it
      const [a, b, c, d] = [height[0], height[2], height[4], height[6]];
      for (const [q, h] of [[0, a], [2, b], [4, c], [6, d]]) {
        if (!(h === h)) continue;
        const [dx, dz] = RING[q], f = flatPiece(x + dx, h, z + dz);
        if (f && Math.abs(f.y - f.gx * dx - f.gz * dz - y) < FLAT) return { y, gx: f.gx, gz: f.gz };
      }
      from = y - 0.002;
    }
    return null;
  };
  return surface;
}

/** The surface seen from above in every cell of a grid (NaN: nothing there). */
interface Grid { x0: number; z0: number; size: number; nx: number; nz: number; y: Float32Array; gx: Float32Array; gz: Float32Array }
/** The four cells next to one; -1 = outside the grid. */
const beside = (g: Grid, k: number) => {
  const i = k % g.nx;
  return [i > 0 ? k - 1 : -1, i < g.nx - 1 ? k + 1 : -1, k - g.nx, k + g.nx < g.nx * g.nz ? k + g.nx : -1].map((q) => Math.max(-1, q));
};
const SIDES = [[-1, 0], [1, 0], [0, -1], [0, 1]];
/** The cell at a place, -1 = outside the grid. */
const cellOf = (g: Grid, x: number, z: number) => {
  const i = Math.floor((x - g.x0) / g.size), j = Math.floor((z - g.z0) / g.size);
  return i >= 0 && j >= 0 && i < g.nx && j < g.nz ? j * g.nx + i : -1;
};

/** Groups of cells that hang together, over the cells and the steps between them that are allowed. */
function patches(g: Grid, is: (k: number) => boolean, joined: (a: number, b: number) => boolean): number[][] {
  const seen = new Uint8Array(g.y.length), out: number[][] = [];
  for (let s = 0; s < seen.length; s++) {
    if (seen[s] || !is(s)) continue;
    const list = [s];
    seen[s] = 1;
    for (let i = 0; i < list.length; i++) for (const q of beside(g, list[i])) if (q >= 0 && !seen[q] && is(q) && joined(list[i], q)) { seen[q] = 1; list.push(q); }
    out.push(list);
  }
  return out;
}

/** Does the surface go on from a cell to the one next to it, without a step? */
function smooth(g: Grid, a: number, b: number): boolean {
  const rise = Math.abs(b - a) === 1 ? g.gx[a] + g.gx[b] : g.gz[a] + g.gz[b];
  return Math.abs(g.y[b] - g.y[a] - (rise / 2) * Math.sign(b - a) * g.size) < Math.min(1.5, 0.25 + 0.1 * g.size);
}

/**
 * The cells that stand more than 2 m above the ground, given for each cell. A house dug into a slope can be lower than that
 * on its uphill side: one roof (over its ridges, up to its steps) that is mostly raised is taken whole, down to half a
 * metre above the ground.
 */
function raisedCells(g: Grid, under: (k: number) => number): Uint8Array {
  const on = new Uint8Array(g.y.length), high = Float32Array.from(g.y, (y, k) => y - under(k));
  high.forEach((h, k) => { if (h > RAISED) on[k] = 1; });
  for (const p of patches(g, (k) => high[k] > RAISED / 4, (a, b) => smooth(g, a, b))) if (p.filter((k) => on[k]).length > p.length / 2) for (const k of p) on[k] = 1;
  return on;
}

export async function buildRoofHeat(o: {
  engine: ShadingEngine; lat: number; lng: number; northOffsetDeg?: number;
  /** Height above the roof to look from; not given: the panels' own (their middle), 0.3 m without panels. */
  at?: number;
  /** One height for each surface, as the shade-free area has them (shade-area.ts panelHeights); instead of `at`. */
  heights?: SurfaceHeight[] | null;
  maxCells?: number; cancelled?: () => boolean;
}): Promise<RoofHeat | null> {
  const { engine } = o, { panels: solar, parts } = engine, t = engine.triangles, count = t.length / 9;
  if (!count) return null;
  let since = performance.now();
  /** Lets the page breathe; true = stop. */
  const rest = async () => {
    if (performance.now() - since > 14) { await new Promise((r) => setTimeout(r, 0)); since = performance.now(); }
    return !!o.cancelled?.();
  };
  if (await rest()) return null;

  // ---- what to look past: the panels themselves (their rails are too narrow to count), and plants
  const rects = solar.map(rectOf), past = new Uint8Array(count), onPanel = panelIndex(rects, 0.06, () => 0.25);
  const all = new THREE.Box3(), v = new THREE.Vector3(), meshes: Bulk[] = [], built = new Set<THREE.Object3D>(), flats = new Map<THREE.Object3D, [number, number]>();
  const partOf = new Map<Bulk, (typeof parts)[number]>();
  for (const p of parts) {
    // a building: walls as high as a storey in one mesh, or a group of single walls with a slab or a roof sheet on them (the
    // trunks of a wood are no walls, and a crown drawn as a block is no slab)
    let high = 0, walls = 0, slabs = 0;
    for (let k = p.from; k < p.to && high < 80; k++) {
      if (k % 2048 === 0 && await rest()) return null;
      const m2 = facing(t, k, v), s = k * 9, across = (c: number) => Math.max(t[s + c], t[s + c + 3], t[s + c + 6]) - Math.min(t[s + c], t[s + c + 3], t[s + c + 6]);
      if (!(m2 > 0)) continue;
      if (v.y < 0.1 && across(1) >= 2.2) high += m2;
      if (m2 < 1) continue;
      if (v.y < 0.1 && Math.hypot(across(0), across(2)) > 1) walls += m2; else if (v.y > 0.95 && Math.min(across(0), across(2)) > 1) slabs += m2;
    }
    if (high >= 80) for (let q: THREE.Object3D | null = p.mesh; q; q = q.parent) built.add(q);
    if (walls || slabs) for (let q = p.mesh.parent; q; q = q.parent) {
      const sum = flats.get(q) ?? [0, 0];
      flats.set(q, [sum[0] + walls, Math.max(sum[1], walls < slabs / 4 ? slabs : 0)]);
    }
  }
  for (const [q, [walls, slabs]] of flats) if (walls > 80 && slabs > HOUSE) built.add(q);
  for (const p of parts) {
    const box = new THREE.Box3();
    let faces = 0, inside = 0;
    for (let k = p.from; k < p.to; k++) {
      if (k % 2048 === 0 && await rest()) return null;
      const s = k * 9;
      if (!Number.isFinite(t[s] + t[s + 1] + t[s + 2] + t[s + 3] + t[s + 4] + t[s + 5] + t[s + 6] + t[s + 7] + t[s + 8])) { past[k] = 1; inside++; continue; }
      let by = true, face = true;
      for (let c = s; c < s + 9; c += 3) {
        box.expandByPoint(v.set(t[c], t[c + 1], t[c + 2]));
        by &&= onPanel(v.x, v.y, v.z);
        face &&= by && onPanel(v.x, v.y, v.z, 0.045); // (no deeper: panels can lie right on a finely divided roof)
      }
      if (by) inside++;
      if (face) { past[k] = 1; faces++; }
    }
    if (box.isEmpty()) continue;
    all.union(box);
    const bulk = { box, walled: () => hasWalls(t, p.from, p.to), roofed: () => hasRoof(t, p.from, p.to), solar: inside === p.to - p.from };
    meshes.push(bulk); partOf.set(bulk, p);
    // a mesh with a face in the panels, and nothing further off, is a panel through and through, also one 10 cm thick
    if ((faces && inside === p.to - p.from) || namedPlant(p.mesh, built) || isRound(t, p.from, p.to)) past.fill(1, p.from, p.to);
  }
  if (all.isEmpty()) return null;
  const surface = finder(engine, past), top = all.max.y + 1, low = all.min.y, ray = new THREE.Ray();
  // land drawn with a thickness: known by its mesh, as it has its own underside deep under it, like a roof
  const solid = [...landOf(meshes)].map((m) => partOf.get(m)!), notLand = solid.length ? new Uint8Array(count).fill(1) : null;
  for (const p of solid) notLand!.fill(0, p.from, p.to);

  /** The surface under every cell of a grid. */
  const survey = async (b: THREE.Box2, size: number): Promise<Grid | null> => {
    const nx = Math.max(1, Math.ceil((b.max.x - b.min.x) / size)), nz = Math.max(1, Math.ceil((b.max.y - b.min.y) / size)), n = nx * nz;
    const g: Grid = { x0: b.min.x, z0: b.min.y, size, nx, nz, y: new Float32Array(n).fill(NaN), gx: new Float32Array(n), gz: new Float32Array(n) };
    const set = (k: number, y: number, gx: number, gz: number) => { g.y[k] = y; g.gx[k] = gx; g.gz[k] = gz; };
    for (let k = 0; k < n; k++) {
      if (k % 32 === 0 && await rest()) return null;
      const s = surface(g.x0 + (k % nx + 0.5) * size, g.z0 + (Math.floor(k / nx) + 0.5) * size, top, low - 1);
      if (s) set(k, s.y, s.gx, s.gz);
    }
    // a ray can fall through the joint between two tiles or sheets: a gap of less than half a metre in one surface is that surface
    const holes: number[] = [];
    for (let k = 0; k < n; k++) if (beside(g, k).some((q) => q >= 0 && g.y[q] > (g.y[k] === g.y[k] ? g.y[k] + 0.3 : -Infinity))) holes.push(k);
    for (const k of holes) {
      if (await rest()) return null;
      const x = g.x0 + (k % nx + 0.5) * size, z = g.z0 + (Math.floor(k / nx) + 0.5) * size, floor = g.y[k] === g.y[k] ? g.y[k] + 0.3 : low - 1;
      for (const [dx, dz] of [[0.25, 0], [0, 0.25]]) {
        const a = surface(x - dx, z - dz, top, floor), c = a && surface(x + dx, z + dz, top, floor);
        if (!a || !c) continue;
        const gx = (a.gx + c.gx) / 2, gz = (a.gz + c.gz) / 2;
        if (Math.abs(c.y - a.y - 2 * (gx * dx + gz * dz)) > 0.15) continue;
        set(k, (a.y + c.y) / 2, gx, gz);
        break;
      }
    }
    return g;
  };

  /**
   * How high the ground is at every cell: the height of the nearest piece of ground. Ground is a broad surface, not
   * steep, with nothing deep under it (a roof has a floor, a slab, the land under it), and what touches it mostly rises
   * from it (a roof mostly ends in a drop, or on its walls; also a low roof beside a high part, along its other sides). The
   * upper land behind a retaining wall ends in a drop on that side only, and where the model ends on others. The lowest
   * point of the model says little: there can be piles, a lift pit or a basement. No ground drawn: that point after all.
   */
  const groundUnder = async (g: Grid): Promise<Float32Array | null> => {
    const n = g.y.length, out = new Float32Array(n).fill(NaN), m2 = g.size ** 2, up = new THREE.Vector3(0, 1, 0), down = new THREE.Vector3(0, -1, 0), flat = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      if (k % 128 === 0 && await rest()) return null;
      if (!(Math.hypot(g.gx[k], g.gz[k]) < 0.45)) continue; // steeper: a stair, a bank
      ray.origin.set(g.x0 + (k % g.nx + 0.5) * g.size, g.y[k] + 0.1, g.z0 + (Math.floor(k / g.nx) + 0.5) * g.size); ray.direction = down;
      if (notLand && engine.castRay(ray, RAISED, notLand)) { flat[k] = 2; continue; }
      ray.origin.y = low - 1; ray.direction = up;
      const h = engine.castRay(ray, top - low + 1, past);
      if (h && g.y[k] - (low - 1 + h.distance) < RAISED) flat[k] = 1;
    }
    const queue: number[] = [], own = new Int32Array(n);
    let at = 0;
    for (const p of patches(g, (k) => !!flat[k], (a, b) => smooth(g, a, b))) {
      if (p.length * m2 < GROUND) continue;
      at++;
      for (const k of p) own[k] = at;
      // steps: drops to a surface further down; open: it ends with neither a wall nor a drop; ends: open, where the model ends
      let rises = 0, drops = 0, steps = 0, open = 0, ends = 0;
      for (const k of p) beside(g, k).forEach((q, side) => {
        if (q >= 0 && g.y[q] === g.y[q]) {
          if (g.y[q] > g.y[k] + RAISED) rises++; else if (g.y[q] < g.y[k] - RAISED) { drops++; steps++; } else if (own[q] !== at) open++;
          return;
        }
        // it ends here: with a wall under its edge? Looked for from outside, a little under the edge
        const [dx, dz] = SIDES[side];
        ray.origin.set(g.x0 + (k % g.nx + 0.5 + dx) * g.size, g.y[k] - RAISED - 0.1, g.z0 + (Math.floor(k / g.nx) + 0.5 + dz) * g.size);
        ray.direction = new THREE.Vector3(-dx, 0, -dz);
        const { x, z } = ray.origin;
        if (engine.castRay(ray, g.size + 1.5, past)) drops++;
        else { open++; if (q >= 0 || x < all.min.x || x > all.max.x || z < all.min.z || z > all.max.z) ends++; }
      });
      if (await rest()) return null;
      if (p.filter((k) => flat[k] === 2).length < p.length / 2) {
        if (drops > (open + drops) * 0.6) continue;
        if (drops > (rises + drops) * 0.6 && !(ends >= drops && steps > drops * 0.9)) continue;
      }
      for (const k of p) { out[k] = g.y[k]; queue.push(k); }
    }
    if (!queue.length) return out.fill(low);
    for (let i = 0; i < queue.length; i++) for (const q of beside(g, queue[i])) if (q >= 0 && out[q] !== out[q]) { out[q] = out[queue[i]]; queue.push(q); }
    // nothing as large as a house stands on it: then it is no ground but a roof drawn alone (with panels: when it has the size of one)
    if (patches(g, (k) => g.y[k] - out[k] > RAISED, () => true).some((p) => p.length * m2 >= HOUSE)) return out;
    return !solar.length || queue.filter((k) => g.y[k] - out[k] < RAISED).length * m2 < 600 ? out.fill(-Infinity) : out;
  };

  /** The cells under the panels, and how high the panel is above each. */
  const underPanels = (g: Grid) => {
    const out: { k: number; h: number }[] = [];
    for (const p of solar) for (let s = 0; s < p.samples.length; s += 9) {
      const k = cellOf(g, p.samples[s], p.samples[s + 2]), h = k < 0 ? NaN : p.samples[s + 1] - g.y[k];
      if (h > -0.3) out.push({ k, h });
    }
    return out;
  };
  /**
   * The cells of the building the panels stand on; none when they stand on the ground. A table can reach far past the
   * edge of its roof: high above the ground, it stands on the roof close by that is not nearly as far below it.
   */
  const roofUnder = (g: Grid, up: (k: number) => boolean): number[] => {
    const under = underPanels(g), roof = under.filter((u) => up(u.k)), free = under.filter((u) => !up(u.k));
    if (roof.length > under.length * 0.2) return roof.map((u) => u.k);
    if (!(median(free.map((u) => u.h)) > 5)) return [];
    const out = new Set<number>(), m = Math.ceil(3 / g.size);
    for (const { k, h } of free) for (let i = -m; i <= m; i++) for (let j = -m; j <= m; j++) {
      const q = k + j * g.nx + i;
      if (Math.floor(q / g.nx) !== Math.floor(k / g.nx) + j || !up(q)) continue;
      const over = h + g.y[k] - g.y[q];
      if (over > 0 && over < h / 2) out.add(q);
    }
    return [...out];
  };

  /** Which cells are the roof. */
  const roofOf = (g: Grid, up: (k: number) => boolean): Uint8Array => {
    const on = new Uint8Array(g.y.length), under = underPanels(g).map((u) => u.k), roof = roofUnder(g, up), raised = roof.length > 0;
    if (!under.length) return on.map((_, k) => up(k) ? 1 : 0);
    // from the cells under the panels outwards: over the whole building, or (panels on the ground) over the surface they
    // stand on, as far as it goes on without a step
    const px = under.map((k) => k % g.nx), pz = under.map((k) => Math.floor(k / g.nx)), m = 4 / g.size;
    const near = [px.reduce((a, b) => Math.min(a, b)) - m, px.reduce((a, b) => Math.max(a, b)) + m, pz.reduce((a, b) => Math.min(a, b)) - m, pz.reduce((a, b) => Math.max(a, b)) + m];
    const queue = raised ? roof : under;
    queue.forEach((k) => { on[k] = 1; });
    while (queue.length) {
      const k = queue.pop()!;
      for (const q of beside(g, k)) {
        if (q < 0 || on[q]) continue;
        const i = q % g.nx, j = Math.floor(q / g.nx);
        if (raised ? !up(q) : !(Math.abs(g.y[q] - g.y[k]) < Math.max(0.3, g.size * 0.8)) || i < near[0] || i > near[1] || j < near[2] || j > near[3]) continue;
        on[q] = 1; queue.push(q);
      }
    }
    return on;
  };

  // ---- a first look finds the roof: around the panels, or around the middle of the site, and wider while the roof goes on
  const xz = (b: THREE.Box3) => new THREE.Box2(new THREE.Vector2(b.min.x, b.min.z), new THREE.Vector2(b.max.x, b.max.z));
  const whole = xz(all), limit = whole.clone(), look = whole.clone();
  if (solar.length) {
    const pb = new THREE.Box3();
    for (const p of solar) for (let i = 0; i < p.tris.length; i += 3) pb.expandByPoint(v.set(p.tris[i], p.tris[i + 1], p.tris[i + 2]));
    limit.intersect(xz(pb).expandByScalar(150)); // a row of houses can go on through the whole town
    look.copy(xz(pb).expandByScalar(25)).intersect(limit);
  } else {
    const site = xz(siteOf(meshes)), c = site.getCenter(new THREE.Vector2());
    look.copy(site).intersect(new THREE.Box2(c.clone().subScalar(100), c.clone().addScalar(100)));
  }
  let first: Grid, on: Uint8Array, ground: Float32Array, count1 = 0;
  const roofBox = new THREE.Box2();
  for (;;) {
    const w = look.max.x - look.min.x, d = look.max.y - look.min.y;
    const g = await survey(look, Math.max(0.3, Math.sqrt((w * d) / 6000))), under = g && await groundUnder(g);
    if (!g || !under) return null;
    const raised = raisedCells(g, (k) => under[k]), up = (k: number) => !!raised[k];
    first = g; ground = under; on = roofOf(g, up);
    roofBox.makeEmpty(); count1 = 0;
    on.forEach((q, k) => { if (q) { count1++; roofBox.expandByPoint(new THREE.Vector2(k % g.nx, Math.floor(k / g.nx))); } });
    const before = look.clone();
    if (!count1 || roofBox.min.x < 1) look.min.x = Math.max(limit.min.x, look.min.x - w / 2);
    if (!count1 || roofBox.min.y < 1) look.min.y = Math.max(limit.min.y, look.min.y - d / 2);
    if (!count1 || roofBox.max.x > g.nx - 2) look.max.x = Math.min(limit.max.x, look.max.x + w / 2);
    if (!count1 || roofBox.max.y > g.nz - 2) look.max.y = Math.min(limit.max.y, look.max.y + d / 2);
    if (look.equals(before)) break;
  }
  if (!count1) return null;

  // ---- then cells as small as the count allows
  const edge = new THREE.Box2(new THREE.Vector2(first.x0 + (roofBox.min.x - 1) * first.size, first.z0 + (roofBox.min.y - 1) * first.size), new THREE.Vector2(first.x0 + (roofBox.max.x + 2) * first.size, first.z0 + (roofBox.max.y + 2) * first.size));
  const ew = edge.max.x - edge.min.x, ed = edge.max.y - edge.min.y;
  const g = await survey(edge, Math.max(0.2, Math.sqrt((count1 * first.size ** 2) / (o.maxCells ?? 5000)), Math.sqrt((ew * ed) / 60000)));
  if (!g) return null;
  const { nx } = g, xOf = (k: number) => g.x0 + (k % nx + 0.5) * g.size, zOf = (k: number) => g.z0 + (Math.floor(k / nx) + 0.5) * g.size;
  const clamp = (a: number, m: number) => Math.min(m - 1, Math.max(0, Math.floor(a)));
  const groundAt = (x: number, z: number) => ground[clamp((z - first.z0) / first.size, first.nz) * first.nx + clamp((x - first.x0) / first.size, first.nx)];
  const raised = raisedCells(g, (k) => groundAt(xOf(k), zOf(k)));
  on = roofOf(g, (k) => !!raised[k]);
  // the landing of a stair, the top of a post: too small for a panel
  const level = (a: number, c: number) => Math.abs(g.y[a] - g.y[c]) < 0.25 + g.size * 1.2;
  for (const p of patches(g, (k) => !!on[k], level)) if (p.length * g.size ** 2 < 2) for (const k of p) on[k] = 0;
  // a raised plot, or land and house drawn as one block, is as high above the lowest level as a roof. With panels on the
  // house it is known by lying all around it, more than twice as large, and by its edge: lower than a storey above the
  // ground, or the end of the model and very low for its width (see landOf). A terrace around a stair room is higher.
  // The roof of a wide low part can look the same: then no colour is better than a wrong one
  let landLeftOut = false;
  if (solar.length) {
    const under = new Set(underPanels(g).map((u) => u.k)), parts = patches(g, (k) => !!on[k], (a, b) => smooth(g, a, b)), of = new Int32Array(on.length).fill(-1);
    parts.forEach((p, i) => { for (const k of p) of[k] = i; });
    const carry = parts.map((p) => p.filter((k) => under.has(k)).length), house = carry.indexOf(Math.max(...carry));
    parts.forEach((p, i) => {
      if (i === house || carry[i] || p.length < 2 * parts[house].length || parts[house].length * g.size ** 2 < HOUSE || !(g.y[p[0]] < g.y[parts[house][0]] - RAISED)) return;
      let into = 0, edge = 0;
      for (const k of parts[house]) for (const q of beside(g, k)) if (q < 0 || of[q] !== house) { edge++; if (q >= 0 && of[q] === i) into++; }
      if (into < edge * 0.6) return;
      let ends = 0, outer = 0;
      for (const k of p) for (const q of beside(g, k)) if (q < 0 || !on[q]) { outer++; if (q < 0 || !(g.y[q] === g.y[q])) ends++; }
      const up = median(p.map((k) => g.y[k] - groundAt(xOf(k), zOf(k))));
      const is = p.map((k) => k % nx), js = p.map((k) => Math.floor(k / nx)), span = (l: number[]) => (l.reduce((a, b) => Math.max(a, b)) - l.reduce((a, b) => Math.min(a, b)) + 1) * g.size;
      if (!(up < 2.6) && !(ends > outer * 0.8 && median(p.map((k) => g.y[k])) - low < 0.06 * Math.min(span(is), span(js)))) return;
      for (const k of p) on[k] = 0;
      landLeftOut = true;
    });
  }
  if (!on.includes(1)) return null;

  // ---- how high each panel is above the roof (`mid`), and at most, over all of its table's legs around it (`most`)
  const above = rects.map((r) => {
    const hs: number[] = [];
    for (const [a, b] of [[0, 0], [-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]]) {
      v.copy(r.c).addScaledVector(r.u, a * (r.w / 2 + 0.5)).addScaledVector(r.v, b * (r.h / 2 + 0.5));
      const k = cellOf(g, v.x, v.z);
      if (k >= 0 && on[k] && v.y > g.y[k] - 0.1) hs.push(v.y - g.y[k]);
    }
    return { mid: hs[0] ?? NaN, most: hs.reduce((a, b) => Math.max(a, b), 0) };
  });
  const highest = above.reduce((a, h) => Math.max(a, h.most), 0), mids = above.map((h) => h.mid).filter((h) => h === h);
  // (no panel right over the roof: they all hang beside it)
  if (solar.length && !mids.length) mids.push(median(rects.map((r) => r.c.y)) - median([...g.y].filter((_, k) => on[k])));
  const at = o.heights?.length ? o.heights[0].atM : o.at ?? (mids.length ? Math.max(0.15, median(mids)) : 0.3);
  const over = o.heights?.length ? heightsOver(o.heights, (x, z) => { const k = cellOf(g, x, z); return k >= 0 && on[k] ? { y: g.y[k], gx: g.gx[k], gz: g.gz[k] } : null; }) : () => at;
  let least = Infinity, highestAt = -Infinity;

  // ---- the shade. What carries the panels is left out down to the roof: the rails right under them, and further down
  // what is as thin as a leg or a brace (a tank or a stair room under a high structure still gives its shade)
  const suns = yearSuns(o.lat, o.lng, o.northOffsetDeg ?? 0);
  if (!suns.length) return null;
  const total = suns.reduce((s, x) => s + x.w * x.dir.y, 0);
  const skip = new Uint8Array(count);
  let blocked = (r: THREE.Ray, near: number, far: number) => !!engine.castRay(r, far, null, near);
  if (solar.length) {
    const under = panelIndex(rects, 0.3, (i) => (above[i].most || highest) + 0.05);
    for (let k = 0; k < count; k++) {
      if (k % 2048 === 0 && await rest()) return null;
      const s = k * 9;
      if (!under(t[s], t[s + 1], t[s + 2])) continue;
      const long = Math.max(Math.hypot(t[s] - t[s + 3], t[s + 1] - t[s + 4], t[s + 2] - t[s + 5]), Math.hypot(t[s] - t[s + 6], t[s + 1] - t[s + 7], t[s + 2] - t[s + 8]), Math.hypot(t[s + 3] - t[s + 6], t[s + 4] - t[s + 7], t[s + 5] - t[s + 8]));
      const most = 2 * facing(t, k, v) < 0.3 * long ? Infinity : 0.3;
      if (under(t[s], t[s + 1], t[s + 2], most) && under(t[s + 3], t[s + 4], t[s + 5], most) && under(t[s + 6], t[s + 7], t[s + 8], most)) skip[k] = 1;
    }
    // (a very big model is not copied: that would hold up the page)
    blocked = count < 300_000 ? engine.without(skip) : (r, near, far) => !!engine.castRay(r, far, skip, near);
  }
  /** Inside a parapet, a beam or a wall that stands on the roof (close between two faces): no place for a panel. */
  const passed = past.map((p, k) => p | skip[k]);
  const inWall = (k: number) => [[1, 0], [0, 1]].some(([dx, dz]) => [1, -1].every((s) => {
    ray.origin.set(xOf(k), g.y[k] + 0.15, zOf(k)); ray.direction = v.set(s * dx, 0, s * dz);
    return !!engine.castRay(ray, 0.3, passed);
  }));
  const raw = new Float32Array(g.y.length).fill(NaN);
  for (let k = 0; k < raw.length; k++) {
    if (!on[k]) continue;
    if (await rest()) return null;
    if (inWall(k)) continue;
    let lost = 0;
    const up = over(xOf(k), g.y[k], zOf(k));
    least = Math.min(least, up); highestAt = Math.max(highestAt, up);
    ray.origin.set(xOf(k), g.y[k] + up, zOf(k));
    for (const s of suns) { ray.direction = s.dir; if (blocked(ray, NEAR_SKIP_M, 2000)) lost += s.w * s.dir.y; }
    raw[k] = lost / total;
  }
  const loss = soften(raw, nx, g.size, level);

  // the panels: pieces of about 40 × 40 cm, larger on a big plant
  let panels: RoofHeat["panels"] = null;
  if (engine.panels.length) {
    const piece = engine.panels.length > 600 ? 1.2 : engine.panels.length > 150 ? 0.8 : 0.4;
    const quads: number[] = [], pl: number[] = [], c = new THREE.Vector3(), r2 = new THREE.Ray();
    for (const p of engine.panels) {
      const r = rectOf(p), na = Math.max(1, Math.round(r.w / piece)), nb = Math.max(1, Math.round(r.h / piece)), a = r.w / na, h = r.h / nb;
      const mineOnly: number[] = [];
      for (let i = 0; i < na; i++) for (let j = 0; j < nb; j++) {
        if (await rest()) return null;
        const u = (i + 0.5) * a - r.w / 2, vv = (j + 0.5) * h - r.h / 2;
        c.copy(r.c).addScaledVector(r.u, u).addScaledVector(r.v, vv).addScaledVector(p.normal, 0.03);
        for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) quads.push(c.x + r.u.x * su * a / 2 + r.v.x * sv * h / 2, c.y + r.u.y * su * a / 2 + r.v.y * sv * h / 2, c.z + r.u.z * su * a / 2 + r.v.z * sv * h / 2);
        let lost = 0, sum = 0;
        for (const s of suns) {
          const q = p.normal.dot(s.dir);
          if (q <= 0.01) continue; // the sun is behind the panel: nothing there to lose
          sum += s.w * q;
          r2.origin.copy(c); r2.direction.copy(s.dir);
          if (engine.blocked(r2)) lost += s.w * q;
        }
        mineOnly.push(sum ? lost / sum : 0);
      }
      pl.push(...soften(Float32Array.from(mineOnly), nb, piece, () => true));
    }
    panels = { quads: Float32Array.from(quads), loss: Float32Array.from(pl) };
  }
  return { x0: g.x0, z0: g.z0, size: g.size, nx: g.nx, nz: g.nz, loss, cause: new Int16Array(loss.length).fill(-1), names: [], at, ...(least < highestAt ? { atRange: [least, highestAt] as [number, number] } : {}), y: g.y, gx: g.gx, gz: g.gz, panels, ...(landLeftOut ? { landLeftOut } : {}) };
}

/** The map as a coloured skin just above the roof and the panels (never picked, never counted as shade). Dispose its geometry and materials. */
export function roofHeatMesh(h: RoofHeat): THREE.Group {
  const out = new THREE.Group(), c = new THREE.Color();
  out.name = "Shade map";
  const skin = (quads: number[] | Float32Array, loss: ArrayLike<number>, opacity: number) => {
    const n = loss.length, col = new Float32Array(n * 12), idx: number[] = [];
    for (let k = 0; k < n; k++) {
      c.set(heatColor(loss[k]));
      for (let q = 0; q < 4; q++) col.set([c.r, c.g, c.b], k * 12 + q * 3);
      idx.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(quads), 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    m.userData.evgHelper = true;
    m.raycast = () => {};
    m.renderOrder = 2;
    out.add(m);
  };
  const quads: number[] = [], loss: number[] = [], s = h.size / 2;
  for (let k = 0; k < h.loss.length; k++) {
    if (!(h.loss[k] >= 0)) continue;
    const i = k % h.nx, x = h.x0 + (i + 0.5) * h.size, z = h.z0 + ((k - i) / h.nx + 0.5) * h.size;
    for (const [a, b] of [[-s, -s], [-s, s], [s, s], [s, -s]]) quads.push(x + a, h.y[k] + 0.04 + a * h.gx[k] + b * h.gz[k], z + b);
    loss.push(h.loss[k]);
  }
  skin(quads, loss, 0.6);
  if (h.panels) skin(h.panels.quads, h.panels.loss, 0.7);
  out.userData.evgHelper = true;
  return out;
}

export function disposeHeat(g: THREE.Object3D) {
  g.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } });
}
