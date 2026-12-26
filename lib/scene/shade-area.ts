// Shade-free area: how many square metres of the roof get at least 100 / 95 / 90 / 85 / 80 / 75 % of the direct sun an
// unshaded spot gets in a year. Used by the processing (lib/processing/run.ts, which stores it with the shading) and by
// the viewer for designs processed before it existed: same code, same numbers. Nothing here touches the page.
//
//  1. Find the roof. An uploaded SketchUp model does not say which surface is the roof, so it is the broad surface
//     straight under the panels (past the panels themselves and thin members of their structure), grown cell by cell for
//     as long as the surface goes on in the same plane and no wall stands between two cells. It ends by itself at the
//     roof edge, a parapet, a stair room or a tank; it can't step down to the ground. A surface with nothing below it is
//     the ground: then only the area close around the panels is measured.
//  2. Split it where the slope changes (an RCC terrace running into a sloped shed, the two sides of a ridge) and add the
//     surfaces without panels that surely belong to the same building: sloping on from it, a shed standing on the
//     terrace, the terrace going on under the shed, the roof drawn in the Design Studio. Anything less sure (a level
//     roof beside it at another height, maybe the neighbour's) is left out.
//  3. Tell what each one is (RCC roof, tin shed …): the drawing, names in the model, the shape (roof-names.ts,
//     surfaceType in shade-area-result.ts).
//  4. At the height where the panels stand, rays go to the sun through the fixed SIM_YEAR (heatmap.ts sunSamples, with
//     more days and hours than the studio's quick map, each month counting the same). Everything casts shade except the
//     panels and the structure right under them: their shade on the roof below says nothing about the roof.
//  5. The same for points on the panels' own surface, there with everything casting, also the other panel rows.
//
// The grid is turned 18.4° from the panels' direction: roofs run along or across the panels, and an edge that crosses
// the grid at that angle takes and leaves out equal parts of its cells, so small roofs come out right too.
import * as THREE from "three";
import type { ShadingEngine } from "./shading";
import type { Panel } from "./panels";
import { sunSamples, type SunDay } from "./heatmap";
import { SIM_YEAR } from "./sun";
import { minAreaRect } from "./rect";
import { SHADE_AREA_REV, SHADE_CLASSES, inShadeClass, surfaceType, type RoofKind, type ShadeArea, type ShadeAreaResult, type ShadeSurface } from "./shade-area-result";
import { isNeighbour, isPlant, kindByNames, studioPart } from "./roof-names";
import { FLUSH_MAX_M } from "@/lib/engineering/bifacial";

export * from "./shade-area-result";

export interface ShadeAreaOptions {
  /** The model's shade casters with its panels (DesignStage.engine). */
  engine: ShadingEngine;
  lat: number;
  lng: number;
  northOffsetDeg: number;
  /** Work this long at a time, then let the page breathe (ms). */
  sliceMs?: number;
  cancelled?: () => boolean;
  /** The roof was found: a figure will follow. */
  onFound?: () => void;
}

/** Roof points / panel points that rays to the sun are sent from (the rest of the work is far smaller). */
const MAX_POINTS = 1200, MAX_PANEL_POINTS = 700;
/**
 * The year by seven days: the sun climbs from December to June and goes back the same way, so January also stands for
 * November, February for October … Every half hour of daylight, a quarter of an hour later on every other day. Within
 * 2–3 % of the roof area of a calculation every 10 minutes of all 12 months.
 */
const YEAR: SunDay[] = [12, 1, 2, 3, 4, 5, 6].map((month, k) => ({
  month, weight: month === 12 || month === 6 ? 1 : 2, hours: Array.from({ length: 28 }, (_, i) => 5 + (k % 2) / 4 + i / 2),
}));
/** Ground-mounted panels: how far around them the ground is measured, m. */
const GROUND_AROUND = 3;
/** The grid's cells per step, and how many a roof may have. */
const COARSE = 0.5, COARSE_CELLS = 24_000, FINE_CELLS = 7000;
/** Rays are sent from at least this many points of every surface, so a small one next to a big one comes out right too. */
const MIN_POINTS = 250;
/** A surface without panels counts from this size (m²) and this width (m): not an awning, a gutter or a step. */
const EXTRA_M2 = 8, EXTRA_WIDE = 1;
/** Without panels anywhere on that kind of roof: measured close to the roof, which never looks better than it is. */
const EXTRA_AT = 0.3;
/** Slopes are told apart from 3° on; below about 2.6° a roof counts as level, whichever way its rain runs off. */
const SPLIT = Math.tan((3 * Math.PI) / 180), LEVEL = Math.tan((2.6 * Math.PI) / 180);

class Cancelled extends Error {}

/** Splits long work into short slices. */
class Slicer {
  private t = now();
  constructor(private ms: number, private cancelled?: () => boolean) {}
  /** Null while the slice has time left, so tight loops need not wait for nothing. */
  due(): Promise<void> | null {
    if (now() - this.t < this.ms) return null;
    return new Promise<void>((r) => setTimeout(r, 0)).then(() => {
      if (this.cancelled?.()) throw new Cancelled();
      this.t = now();
    });
  }
}
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** Null when it was cancelled; kind "none" when no surface could be found for sure. */
export async function computeShadeArea(o: ShadeAreaOptions): Promise<ShadeAreaResult | null> {
  try {
    return await run(o);
  } catch (e) {
    if (e instanceof Cancelled) return null;
    throw e;
  }
}

const DOWN = new THREE.Vector3(0, -1, 0), UP = new THREE.Vector3(0, 1, 0);

/** A panel as a flat rectangle with its own axes: `u` along, `w` across, `n` up out of the glass. */
interface Rect { c: THREE.Vector3; u: THREE.Vector3; w: THREE.Vector3; n: THREE.Vector3; a: number; b: number; r: number }

function rectOf(p: Panel): Rect | null {
  const n = p.normal;
  const e = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
  const u = e.addScaledVector(n, -e.dot(n)).normalize(), w = new THREE.Vector3().crossVectors(n, u);
  const pts: [number, number][] = [];
  const v = new THREE.Vector3();
  for (let i = 0; i + 2 < p.tris.length; i += 3) {
    v.set(p.tris[i] - p.center.x, p.tris[i + 1] - p.center.y, p.tris[i + 2] - p.center.z);
    pts.push([v.dot(u), v.dot(w)]);
  }
  const r = minAreaRect(pts);
  if (!r) return null;
  const c = p.center.clone().addScaledVector(u, r.c[0]).addScaledVector(w, r.c[1]);
  const ax = u.clone().multiplyScalar(r.ax[0]).addScaledVector(w, r.ax[1]).normalize();
  return { c, u: ax, w: new THREE.Vector3().crossVectors(n, ax), n, a: r.long / 2, b: r.short / 2, r: Math.hypot(r.long, r.short) / 2 };
}

/** Panels by where they are in plan. */
class PanelIndex {
  private cells = new Map<string, number[]>();
  readonly box = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  constructor(readonly rects: Rect[], private reach: number) {
    rects.forEach((r, i) => {
      const R = r.r + reach;
      const b = this.box;
      b.x0 = Math.min(b.x0, r.c.x - R); b.x1 = Math.max(b.x1, r.c.x + R); b.z0 = Math.min(b.z0, r.c.z - R); b.z1 = Math.max(b.z1, r.c.z + R);
      for (let x = Math.floor((r.c.x - R) / 2); x <= Math.floor((r.c.x + R) / 2); x++) for (let z = Math.floor((r.c.z - R) / 2); z <= Math.floor((r.c.z + R) / 2); z++) {
        const k = `${x},${z}`;
        const l = this.cells.get(k);
        if (l) l.push(i); else this.cells.set(k, [i]);
      }
    });
  }
  /** Calls `f` for the panels near a plan position until it says true. */
  some(x: number, z: number, f: (r: Rect, i: number) => boolean): boolean {
    const b = this.box;
    if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) return false;
    const l = this.cells.get(`${Math.floor(x / 2)},${Math.floor(z / 2)}`);
    if (l) for (const i of l) if (f(this.rects[i], i)) return true;
    return false;
  }
  /** Is a plan position within `m` metres of a panel (m ≤ the index's reach)? */
  near(x: number, z: number, m: number) {
    return this.some(x, z, (r) => {
      const dx = x - r.c.x, dz = z - r.c.z;
      // on the panel's plane straight above or below the position
      const dy = -(r.n.x * dx + r.n.z * dz) / r.n.y;
      const p = Math.max(0, Math.abs(dx * r.u.x + dy * r.u.y + dz * r.u.z) - r.a), q = Math.max(0, Math.abs(dx * r.w.x + dy * r.w.y + dz * r.w.z) - r.b);
      return p * p + q * q <= m * m;
    });
  }
}

/** Panels that touch edge to edge share a table: they stand on one surface. */
function tablesOf(rects: Rect[], index: PanelIndex): number[][] {
  const parent = rects.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const p = new THREE.Vector3(), d = new THREE.Vector3();
  rects.forEach((r, i) => {
    for (const [s, t] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      p.copy(r.c).addScaledVector(r.u, s * r.a).addScaledVector(r.w, t * r.b);
      index.some(p.x, p.z, (q, j) => {
        if (j !== i && q.n.dot(r.n) > 0.995) {
          d.copy(p).sub(q.c);
          if (Math.abs(d.dot(q.n)) < 0.15 && Math.abs(d.dot(q.u)) < q.a + 0.3 && Math.abs(d.dot(q.w)) < q.b + 0.3) parent[find(i)] = find(j);
        }
        return false;
      });
    }
  });
  const groups = new Map<number, number[]>();
  rects.forEach((_, i) => { const r = find(i); const g = groups.get(r); if (g) g.push(i); else groups.set(r, [i]); });
  return [...groups.values()];
}

/** A surface found from one starting point, as grid cells. */
interface Surface {
  size: number;
  /** Cell keys → position in the lists. */
  at: Map<number, number>;
  i: number[]; j: number[]; y: number[];
  /** Stopped because it had too many cells. */
  full: boolean;
}
interface Seed { x: number; y: number; z: number; gx: number; gz: number }

/** Part of a found surface with one slope: a surface of the result. */
interface Piece {
  ground: boolean;
  /** Its cells in the list of all cells. */
  cells: number[];
  gx: number; gz: number;
  panels: number;
  hs: number[];
}

const KEY = 1 << 20;
const key = (i: number, j: number) => (i + KEY / 2) * KEY + (j + KEY / 2);

async function run(o: ShadeAreaOptions): Promise<ShadeAreaResult | null> {
  const { engine } = o;
  const none: ShadeAreaResult = { rev: SHADE_AREA_REV, kind: "none" };
  const slice = new Slicer(o.sliceMs ?? 12, o.cancelled);
  let wait: Promise<void> | null;
  const tris = engine.triangles;
  const count = Math.floor(tris.length / 9);
  const panels = engine.panels.filter((p) => p.normal.y > 0.3 && p.tris.length >= 9);
  const rects: Rect[] = [];
  const glass = new Map<Panel, number>(); // m² of one panel, by its outline (its triangles can hold both the glass and the frame under it)
  for (const p of panels) { const r = rectOf(p); if (r) { rects.push(r); glass.set(p, 4 * r.a * r.b); } if ((wait = slice.due())) await wait; }
  if (!rects.length || !count) return none;
  const sun = sunSamples(o.lat, o.lng, { year: SIM_YEAR, northOffsetDeg: o.northOffsetDeg, days: YEAR });
  if (!sun.length) return none;
  const index = new PanelIndex(rects, GROUND_AROUND);

  // ---- which triangles are the panels themselves, and which the structure carrying them
  const skip = new Uint8Array(count);
  const narrow: number[] = [];
  const v = new THREE.Vector3();
  const onPanel = (t: number) => index.some(tris[t], tris[t + 2], (r) => {
    for (let k = 0; k < 9; k += 3) {
      v.set(tris[t + k], tris[t + k + 1], tris[t + k + 2]).sub(r.c);
      const h = v.dot(r.n);
      if (h > 0.03 || h < -0.07 || Math.abs(v.dot(r.u)) > r.a + 0.04 || Math.abs(v.dot(r.w)) > r.b + 0.04) return false;
    }
    return true;
  });
  const underPanel = (x: number, y: number, z: number) => index.some(x, z, (r) => {
    v.set(x - r.c.x, y - r.c.y, z - r.c.z);
    const down = v.dot(r.n);
    if (down > 0.05) return false;
    v.y -= down / r.n.y; // straight up onto the panel's plane
    return Math.abs(v.dot(r.u)) <= r.a + 0.5 && Math.abs(v.dot(r.w)) <= r.b + 0.5;
  });
  let lowest = Infinity, others = 0;
  for (let k = 0; k < count; k++) {
    if (k % 512 === 0 && (wait = slice.due())) await wait;
    const t = k * 9;
    const x = tris[t], z = tris[t + 2], b = index.box;
    lowest = Math.min(lowest, tris[t + 1], tris[t + 4], tris[t + 7]);
    if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) { others++; continue; }
    if (onPanel(t)) { skip[k] = 1; continue; }
    others++;
    if (triWidth(tris, t) <= 0.2 && underPanel(x, tris[t + 1], z) && underPanel(tris[t + 3], tris[t + 4], tris[t + 5]) && underPanel(tris[t + 6], tris[t + 7], tris[t + 8])) narrow.push(k);
  }
  const members = await thinMembers(engine, narrow, slice);
  for (const k of members) skip[k] = 2;
  // trees give shade, but take no roof away: a surface is looked for through their leaves
  const past = skip.slice();
  for (const { mesh, from, to } of engine.parts) if (isPlant(mesh)) past.fill(3, from, to);

  // ---- the surface under each panel
  const ray = new THREE.Ray();
  /** Height of the surface between two heights at a plan position; null = none. */
  const surfaceIn = (x: number, z: number, top: number, bottom: number): number | null => {
    ray.origin.set(x, top, z); ray.direction.copy(DOWN);
    const h = engine.castRay(ray, top - bottom, past);
    return h ? top - h.distance : null;
  };
  const S = 0.3;
  /** The first broad surface straight below a point: not a pipe, a rail or the edge of something. */
  const standsOn = (x: number, y: number, z: number): Seed | null => {
    let top = y;
    for (let k = 0; k < 10; k++) {
      const h = surfaceIn(x, z, top, y - 60);
      if (h === null) return null;
      const side = ([[S, 0], [-S, 0], [0, S], [0, -S]] as const).map(([dx, dz]) => surfaceIn(x + dx, z + dz, h + 0.35, h - 0.35));
      const [e, w, s, n] = side;
      const flat = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a + b - 2 * h) < 0.08;
      const one = (a: number | null, b: number | null) => (a === null) !== (b === null); // beside an edge
      if ((flat(e, w) && (flat(s, n) || one(s, n))) || (flat(s, n) && one(e, w))) {
        return { x, y: h, z, gx: flat(e, w) ? (e! - w!) / (2 * S) : 0, gz: flat(s, n) ? (s! - n!) / (2 * S) : 0 };
      }
      top = h - 0.002;
    }
    return null;
  };
  const tables = tablesOf(rects, index);
  /** Per table: the starting points, and how high the panel is above each. */
  const found: { seed: Seed; h: number }[][] = [];
  const spots = [[0, 0], [0.6, 0.5], [-0.6, 0.5], [0.6, -0.5], [-0.6, -0.5]];
  for (const t of tables) {
    const list: { seed: Seed; h: number }[] = [];
    // big tables: every few panels are enough
    const each = Math.max(1, Math.floor(t.length / 60));
    for (let i = 0; i < t.length; i += each) {
      const r = rects[t[i]];
      for (const [a, b] of spots) {
        v.copy(r.c).addScaledVector(r.u, a * r.a).addScaledVector(r.w, b * r.b);
        const y = v.y, seed = standsOn(v.x, y - 0.005, v.z);
        if (seed) list.push({ seed, h: y - seed.y });
      }
      if ((wait = slice.due())) await wait;
    }
    found.push(list);
  }

  // ---- the grid: turned from the panels' direction (rounded, so the same design always gets the same grid)
  let cs = 0, sn = 0;
  for (const r of rects) { const a = 4 * Math.atan2(r.u.z, r.u.x); cs += Math.cos(a); sn += Math.sin(a); }
  const turn = Math.round((Math.atan2(sn, cs) / 4) * (180 / Math.PI) / 5) * 5 * (Math.PI / 180) + Math.atan(1 / 3);
  const cT = Math.cos(turn), sT = Math.sin(turn);
  const toX = (i: number, j: number, size: number) => (i * cT - j * sT) * size, toZ = (i: number, j: number, size: number) => (i * sT + j * cT) * size;

  /** Grows a surface from its starting points, within `only` and not onto cells it may `not` take. */
  const grow = async (seeds: Seed[], size: number, max: number, g: { only?: (x: number, z: number) => boolean; not?: (i: number, j: number, y: number) => boolean; level?: number } = {}): Promise<Surface> => {
    const f: Surface = { size, at: new Map(), i: [], j: [], y: [], full: false };
    const GX: number[] = [], GZ: number[] = [];
    const tol = 0.06 + 0.03 * size;
    const height = (x: number, z: number, guess: number, off = tol) => {
      if (g.level !== undefined) return g.level;
      const h = surfaceIn(x, z, guess + 0.35, guess - 0.35);
      return h !== null && Math.abs(h - guess) <= off ? h : null;
    };
    const add = (i: number, j: number, y: number, gx: number, gz: number) => {
      f.at.set(key(i, j), f.i.length);
      f.i.push(i); f.j.push(j); f.y.push(y); GX.push(gx); GZ.push(gz);
    };
    for (const s of seeds) {
      const i = Math.round((s.x * cT + s.z * sT) / size), j = Math.round((-s.x * sT + s.z * cT) / size);
      if (f.at.has(key(i, j))) continue;
      const x = toX(i, j, size), z = toZ(i, j, size);
      if (g.only && !g.only(x, z)) continue;
      const y = height(x, z, s.y + s.gx * (x - s.x) + s.gz * (z - s.z), tol + 0.1 * size);
      if (y !== null && !g.not?.(i, j, y) && !walled(s.x, s.y, s.z, x, y, z)) add(i, j, y, s.gx, s.gz);
    }
    const R = Math.max(2, Math.min(4, Math.ceil(1 / size)));
    for (let q = 0; q < f.i.length; q++) {
      if ((wait = slice.due())) await wait;
      if (f.i.length > max) { f.full = true; break; }
      const i0 = f.i[q], j0 = f.j[q], x0 = toX(i0, j0, size), z0 = toZ(i0, j0, size);
      // the plane through the cells already found around it (corrugation evened out)
      let n = 0, mx = 0, mz = 0, my = 0, xx = 0, xz = 0, zz = 0, xy = 0, zy = 0;
      for (let a = -R; a <= R; a++) for (let b = -R; b <= R; b++) {
        const k = f.at.get(key(i0 + a, j0 + b));
        if (k === undefined) continue;
        const dx = toX(a, b, size), dz = toZ(a, b, size), y = f.y[k];
        n++; mx += dx; mz += dz; my += y; xx += dx * dx; xz += dx * dz; zz += dz * dz; xy += dx * y; zy += dz * y;
      }
      mx /= n; mz /= n; my /= n;
      const l = 0.5 * size * size;
      const A = xx - n * mx * mx + l, B = xz - n * mx * mz, C = zz - n * mz * mz + l;
      const P = xy - n * mx * my + l * GX[q], Q = zy - n * mz * my + l * GZ[q], det = A * C - B * B;
      const gx = (P * C - Q * B) / det, gz = (A * Q - B * P) / det;
      GX[q] = gx; GZ[q] = gz;
      for (const [a, b] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const i = i0 + a, j = j0 + b;
        if (f.at.has(key(i, j))) continue;
        const x = toX(i, j, size), z = toZ(i, j, size);
        if (g.only && !g.only(x, z)) continue;
        const y = height(x, z, my + gx * (x - x0 - mx) + gz * (z - z0 - mz));
        if (y === null || g.not?.(i, j, y) || walled(x0, f.y[q], z0, x, y, z) || (g.level === undefined && gap(x0, f.y[q], z0, x, y, z))) continue;
        add(i, j, y, gx, gz);
      }
    }
    return f;
  };
  /** Does a wall (parapet, stair room, tank) stand between two neighbouring spots? */
  function walled(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    ray.origin.set(x0, y0 + 0.15, z0);
    ray.direction.set(x1 - x0, y1 - y0, z1 - z0);
    const d = ray.direction.length();
    if (d < 1e-6) return false;
    ray.direction.divideScalar(d);
    return !!engine.castRay(ray, d, past);
  }
  /** With big cells: is there a gap between two neighbouring spots (two buildings side by side at one height)? */
  function gap(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 0.25 - 1e-6);
    for (let k = 1; k < n; k++) {
      const t = k / n, y = y0 + (y1 - y0) * t;
      if (surfaceIn(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, y + 0.35, y - 0.35) === null) return true;
    }
    return false;
  }
  const holds = (f: Surface, s: Seed) => {
    const i = Math.round((s.x * cT + s.z * sT) / f.size), j = Math.round((-s.x * sT + s.z * cT) / f.size);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const k = f.at.get(key(i + a, j + b));
      if (k === undefined) continue;
      const dx = toX(i + a, j + b, f.size) - s.x, dz = toZ(i + a, j + b, f.size) - s.z;
      if (Math.abs(f.y[k] - s.gx * dx - s.gz * dz - s.y) < 0.15) return true;
    }
    return false;
  };

  const said = new Map<ShadingEngine["parts"][number], { studio: ReturnType<typeof studioPart>; name: RoofKind | "mixed" | null; other: boolean }>();
  let withPanels: Set<THREE.Object3D> | null = null;
  /** Upright faces of the model, listed when first needed. */
  let uprights: { t: number; m2: number }[] | null = null;

  // ---- a first coarse look: the separate surfaces, and which one each table stands on
  const seen: { f: Surface; roof: boolean; area: number; stands: { seed: Seed; h: number; t: number }[]; panels: number }[] = [];
  let placed = 0;
  for (let t = 0; t < tables.length; t++) {
    const list = found[t];
    const votes = new Map<number, number[]>();
    for (let q = 0; q < list.length; q++) {
      let k = seen.findIndex((c) => holds(c.f, list[q].seed));
      if (k < 0) {
        if (seen.length >= 60) continue;
        let f = await grow([list[q].seed], COARSE, COARSE_CELLS / 4);
        if (!f.i.length) continue;
        const roof = await isRaised(f);
        if (f.full && roof) for (const s of [COARSE * 2, COARSE * 4, COARSE * 8]) { f = await grow([list[q].seed], s, COARSE_CELLS); if (!f.full) break; }
        k = seen.push({ f, roof, area: f.i.length * f.size ** 2, stands: [], panels: 0 }) - 1;
      }
      const l = votes.get(k);
      if (l) l.push(q); else votes.set(k, [q]);
    }
    // under a raised table there may also be a tank, a stair room or a walkway: it stands on the largest of them that is
    // under a good part of it
    let best = -1;
    for (const [k, l] of votes) if (l.length >= list.length / 4 && (best < 0 || seen[k].area > seen[best].area)) best = k;
    if (best < 0 || seen[best].area < 3) continue;
    placed += tables[t].length;
    seen[best].panels += tables[t].length;
    for (const q of votes.get(best)!) seen[best].stands.push({ ...list[q], t });
  }
  let chosen = seen.filter((c) => c.panels);
  const sure = rects.length * 0.7;
  if (chosen.some((c) => c.roof && c.f.full) || placed < sure) chosen = [];
  // mostly roofs, and a few panels on the ground: the roofs
  const roofs = chosen.filter((c) => c.roof);
  if (roofs.reduce((s, c) => s + c.panels, 0) >= sure) chosen = roofs;
  // nothing at all is drawn under the panels: ground-mounted in a studio design, whose ground is not part of the model
  let level: number | undefined;
  if (!chosen.length) {
    if (found.some((l) => l.length)) return none;
    let foot = Infinity;
    for (const k of members) for (let c = 1; c < 9; c += 3) foot = Math.min(foot, tris[k * 9 + c]);
    // only when the legs end at the bottom of the model and its surroundings are drawn too
    if (!Number.isFinite(foot) || foot > lowest + 0.5 || others <= members.length) return none;
    level = foot;
  }
  o.onFound?.();

  // ---- the final grid: all cells of all surfaces in one list, and the pieces of one slope they fall into
  const near = (x: number, z: number) => index.near(x, z, GROUND_AROUND);
  const rough = level === undefined ? chosen.reduce((s, c) => s + (c.roof ? c.area : Math.min(c.area, rects.length * 25)), 0) : rects.length * 25;
  const size = Math.min(3, Math.max(0.2, Math.sqrt(rough / FINE_CELLS)));
  const median = (a: number[]) => [...a].sort((p, q) => p - q)[Math.floor((a.length - 1) / 2)];
  const I: number[] = [], J: number[] = [], Y: number[] = [], pieceOf: number[] = [];
  const pieces: Piece[] = [];
  const stack = new Map<number, number[]>(); // the cells at a grid place, one above the other
  const cellAt = (i: number, j: number, y: number, off = 0.15) => stack.get(key(i, j))?.find((k) => Math.abs(Y[k] - y) < off);
  const mine = (i: number, j: number, y: number) => cellAt(i, j, y) !== undefined;
  const iOf = (x: number, z: number) => Math.round((x * cT + z * sT) / size), jOf = (x: number, z: number) => Math.round((-x * sT + z * cT) / size);
  /** Takes a grown surface over, split where its slope changes; the numbers of its new pieces. */
  const take = async (f: Surface, ground: boolean): Promise<number[]> => {
    const own: number[] = [];
    for (let k = 0; k < f.i.length; k++) if (!mine(f.i[k], f.j[k], f.y[k])) own.push(k); // two starts of one roof
    if (!own.length) return [];
    const parts = ground ? [{ cells: own, gx: 0, gz: 0 }] : await splitBySlope(own.map((k) => f.i[k]), own.map((k) => f.j[k]), own.map((k) => f.y[k]), size, toX, toZ, slice).then((l) => l.map((p) => ({ ...p, cells: p.cells.map((q) => own[q]) })));
    return parts.map((p) => {
      const n = pieces.push({ ground, gx: p.gx, gz: p.gz, cells: [], panels: 0, hs: [] }) - 1;
      for (const k of p.cells) {
        const id = I.push(f.i[k]) - 1, place = key(f.i[k], f.j[k]);
        J.push(f.j[k]); Y.push(f.y[k]); pieceOf.push(n); pieces[n].cells.push(id);
        const l = stack.get(place);
        if (l) l.push(id); else stack.set(place, [id]);
      }
      return n;
    });
  };
  if (level !== undefined) {
    const f = await grow(rects.map((r) => ({ x: r.c.x, y: level!, z: r.c.z, gx: 0, gz: 0 })), size, FINE_CELLS * 8, { only: near, level });
    if (f.full) return none;
    const [n] = await take(f, true);
    if (n === undefined) return none;
    pieces[n].panels = rects.length;
    pieces[n].hs = rects.map((r) => r.c.y - level!);
  } else {
    for (const c of chosen) {
      const f = await grow(c.stands.map((s) => s.seed), size, FINE_CELLS * 8, { only: c.roof ? undefined : near });
      if (f.full) return none;
      await take(f, !c.roof);
    }
    // which piece each table stands on
    for (const c of chosen) {
      const votes = new Map<number, Map<number, number[]>>();
      for (const { seed: s, h, t } of c.stands) {
        const i = iOf(s.x, s.z), j = jOf(s.x, s.z);
        let k: number | undefined;
        for (const [a, b] of [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]]) if ((k = cellAt(i + a, j + b, s.y, 0.1 + 0.5 * size)) !== undefined) break;
        if (k === undefined) continue;
        const of = votes.get(t) ?? new Map<number, number[]>();
        votes.set(t, of);
        of.set(pieceOf[k], [...(of.get(pieceOf[k]) ?? []), h]);
      }
      for (const [t, of] of votes) {
        const [n, hs] = [...of].sort((a, b) => b[1].length - a[1].length)[0];
        pieces[n].panels += tables[t].length;
        pieces[n].hs.push(...hs);
      }
    }
    await addNeighbours();
  }

  // ---- what each piece is, and the height it is measured at
  const kept: { p: Piece; type: Pick<ShadeSurface, "type" | "by">; slopeDeg: number; waves: boolean; flush: boolean | null; at: number }[] = [];
  for (const p of pieces) {
    if (!p.cells.length) continue;
    const slopeDeg = p.ground ? 0 : (Math.atan(Math.hypot(p.gx, p.gz)) * 180) / Math.PI;
    const at = p.panels ? Math.max(0.1, median(p.hs)) : NaN, flush = p.panels ? at < FLUSH_MAX_M : null;
    if (p.ground) { if (p.panels) kept.push({ p, type: { type: "ground", by: null }, slopeDeg, waves: false, flush, at }); continue; }
    const waves = await isCorrugated(p), said = await saidOf(p);
    const type = surfaceType({ slopeDeg, waves, flush }, said);
    // without panels on it: only a real roof whose type is sure
    if (!p.panels && (type.type === "roof" || said.other || !(await isRoofSized(p)))) continue;
    kept.push({ p, type, slopeDeg, waves, flush, at });
  }
  for (const k of kept) if (Number.isNaN(k.at)) {
    const same = kept.filter((q) => q.p.panels && q.type.type === k.type.type).flatMap((q) => q.p.hs);
    k.at = same.length ? Math.max(0.1, median(same)) : EXTRA_AT;
  }
  const free: number[][] = [], used = new Set(kept.map((k) => k.p));
  for (const { p, at } of kept) {
    const list: number[] = [];
    for (const k of p.cells) {
      if ((wait = slice.due())) await wait;
      // under another roof of the site (the terrace below a shed on posts), or something stands on it, lower than the panels
      if (stack.get(key(I[k], J[k]))!.some((q) => Y[q] > Y[k] + 0.5 && used.has(pieces[pieceOf[q]]))) continue;
      ray.origin.set(toX(I[k], J[k], size), Y[k] + 0.05, toZ(I[k], J[k], size)); ray.direction.copy(UP);
      if (!engine.castRay(ray, at - 0.05, past)) list.push(k);
    }
    free.push(list);
  }
  const cellCount = free.reduce((s, l) => s + l.length, 0);
  if (!cellCount) return none;

  // ---- the year's sun on every cell, or on an evenly spread share of the cells of a big roof
  const total = sun.reduce((s, x) => s + x.w, 0);
  const surfaces: ShadeSurface[] = [];
  for (let n = 0; n < kept.length; n++) {
    const { p, type, slopeDeg, waves, flush, at } = kept[n], list = free[n];
    if (!list.length) continue;
    const points = Math.max(MIN_POINTS, (MAX_POINTS * list.length) / cellCount);
    const every = Math.ceil(list.length / points), lean = evenLattice(every);
    // on a slope the area is that of the sheet, not of its plan
    const m2 = size * size * Math.sqrt(1 + p.gx * p.gx + p.gz * p.gz);
    const sums = SHADE_CLASSES.map(() => 0);
    let looked = 0, open = 0;
    for (const k of list) {
      if ((((I[k] + lean * J[k]) % every) + every) % every !== 0) continue;
      if ((wait = slice.due())) await wait;
      looked++;
      let lost = 0;
      const x = toX(I[k], J[k], size), y = Y[k] + at, z = toZ(I[k], J[k], size);
      ray.origin.set(x, y, z);
      for (const s of sun) {
        ray.direction.copy(s.dir);
        if (engine.castRay(ray, 2000, skip, 0.01)) lost += s.w;
      }
      const loss = lost / total;
      // in no class anyway: does it lie under a slab (inside a stair room, below a tank's platform)? Then it is no open roof
      if (loss > 0.25 && underSlab(x, y, z)) continue;
      open++;
      SHADE_CLASSES.forEach((pct, i) => { if (inShadeClass(loss, pct)) sums[i]++; });
    }
    if (!open) continue;
    const scale = (m2 * list.length) / looked;
    const mid = list.reduce((s, k) => [s[0] + toX(I[k], J[k], size) / list.length, s[1] + toZ(I[k], J[k], size) / list.length], [0, 0]);
    let c = list[0], far = Infinity;
    for (const k of list) { const d = Math.hypot(toX(I[k], J[k], size) - mid[0], toZ(I[k], J[k], size) - mid[1]); if (d < far) { far = d; c = k; } }
    surfaces.push({
      ...type, panels: p.panels, at: [r1(toX(I[c], J[c], size)), r1(Y[c]), r1(toZ(I[c], J[c], size))], slopeDeg: r1(slopeDeg), waves, flush,
      totalM2: r1(open * scale), classes: SHADE_CLASSES.map((pct, i) => ({ pct, m2: r1(sums[i] * scale) })), atM: Math.round(at * 100) / 100,
    });
  }
  if (!surfaces.some((s) => s.panels)) return none;
  surfaces.sort((a, b) => b.panels - a.panels || b.totalM2 - a.totalM2);
  return { rev: SHADE_AREA_REV, kind: "area", surfaces: surfaces.slice(0, 60), panels: await panelSurface(engine, sun, slice, (p) => glass.get(p) ?? p.area) };

  // ---------------------------------------------------------------- surfaces without panels that belong to the same building

  /** Grows a surface from one spot beside, on or below a piece; the numbers of its pieces when it is a roof on its own. */
  async function tryExtra(s: Seed): Promise<number[]> {
    if (pieces.length >= 60) return [];
    const f = await grow([s], size, FINE_CELLS * 4, { not: mine });
    if (f.full || f.i.length * size * size < EXTRA_M2 || !(await isRaised(f))) return [];
    return take(f, false);
  }
  /** The part of the model a surface is on at a spot. */
  function partAt(x: number, y: number, z: number, off = 0.1) {
    ray.origin.set(x, y + off, z); ray.direction.copy(DOWN);
    const h = engine.castRay(ray, 2 * off, past);
    return h ? partOf(engine, h.tri) : null;
  }
  async function addNeighbours() {
    for (let n = 0; n < pieces.length && n < 40; n++) {
      const p = pieces[n];
      if (p.ground || (!p.panels && p.cells.length * size * size < EXTRA_M2)) continue;
      const beside: Seed[] = [], below: Seed[] = [];
      for (const k of p.cells) {
        for (const [a, b] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
          if (mine(I[k] + a, J[k] + b, Y[k] + slopeStep(p, a, b))) continue;
          if ((wait = slice.due())) await wait;
          const x0 = toX(I[k], J[k], size), z0 = toZ(I[k], J[k], size), dx = toX(a, b, size) / size, dz = toZ(a, b, size) / size;
          // beside it, starting at the same height and going on at another slope (over a ridge, from the terrace onto the shed)
          const x = x0 + dx * size, z = z0 + dz * size, y = Y[k] + slopeStep(p, a, b), h = surfaceIn(x, z, y + 0.15 + size * 0.6, y - 0.15 - size * 0.6);
          if (h !== null && !mine(I[k] + a, J[k] + b, h) && !walled(x0, Y[k], z0, x, h, z)) {
            const s = standsOn(x + dx * 0.45, h + 0.5, z + dz * 0.45);
            if (s && Math.hypot(s.gx - p.gx, s.gz - p.gz) >= SPLIT && Math.abs(s.y - (s.gx * dx + s.gz * dz) * 0.45 - h) < 0.1) { beside.push(s); continue; }
          }
          // further down beside it, going on under it: the terrace the shed stands on
          const xo = x0 + dx * (size + 0.6), zo = z0 + dz * (size + 0.6);
          const low = surfaceIn(xo, zo, Y[k] - 1.5, Y[k] - 12);
          if (low === null || surfaceIn(xo, zo, Y[k] + 6, low + 0.2) !== null) continue;
          const xi = x0 - dx * 0.6, zi = z0 - dz * 0.6, under = surfaceIn(xi, zi, low + 0.2, low - 0.2);
          if (under === null || Math.abs(under - low) > 0.1) continue;
          const part = partAt(xo, low, zo);
          if (!part || part !== partAt(xi, under, zi)) continue; // the same object goes on: not the neighbour's roof
          const s = standsOn(xo, low + 0.3, zo);
          if (s) below.push(s);
        }
      }
      for (const list of [beside, below]) if (list.length * size >= 1.5) await grownFrom(list);
      if (p.panels && Math.hypot(p.gx, p.gz) < LEVEL) await onTop(p);
    }
    // the roof drawn in the Design Studio, when all panels stand on another part of the building
    for (const part of engine.parts) {
      if (!studioPart(part.mesh)?.building) continue;
      for (let t = part.from * 9; t < part.to * 9; t += 9) {
        const s = standsOn((tris[t] + tris[t + 3] + tris[t + 6]) / 3, (tris[t + 1] + tris[t + 4] + tris[t + 7]) / 3 + 0.3, (tris[t + 2] + tris[t + 5] + tris[t + 8]) / 3);
        if (s && partAt(s.x, s.y, s.z) === part && !mine(iOf(s.x, s.z), jOf(s.x, s.z), s.y) && (await tryExtra(s)).length) break;
      }
    }
  }
  /** Tries starting spots until each lies on a surface found, or a few have failed. */
  async function grownFrom(list: Seed[]) {
    let failed = 0;
    for (let q = 0; q < list.length && failed < 4; q += Math.max(1, Math.floor(list.length / 24))) {
      const s = list[q];
      if (cellAt(iOf(s.x, s.z), jOf(s.x, s.z), s.y, 0.1 + size) !== undefined) continue;
      if (!(await tryExtra(s)).length) failed++;
    }
  }
  /** A shed standing on a terrace: a sloped or corrugated sheet above it, with the terrace's slab going on below. */
  async function onTop(p: Piece) {
    let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity, y = 0;
    for (const k of p.cells) { i0 = Math.min(i0, I[k]); i1 = Math.max(i1, I[k]); j0 = Math.min(j0, J[k]); j1 = Math.max(j1, J[k]); y += Y[k] / p.cells.length; }
    const step = Math.max(1, Math.round(0.8 / size), Math.ceil(Math.sqrt(((i1 - i0) * (j1 - j0)) / 1500)));
    const slab = (x: number, z: number) => surfaceIn(x, z, y + 0.4, y - 0.4) !== null;
    let failed = 0;
    for (let i = i0; i <= i1; i += step) for (let j = j0; j <= j1; j += step) {
      if ((wait = slice.due())) await wait;
      const x = toX(i, j, size), z = toZ(i, j, size), h = surfaceIn(x, z, y + 9, y + 1);
      if (h === null || failed >= 6 || cellAt(i, j, h, 0.1 + size) !== undefined || !slab(x, z)) continue;
      const s = standsOn(x, h + 0.05, z);
      if (!s || s.y < y + 1 || Math.hypot(s.gx, s.gz) < Math.tan((4 * Math.PI) / 180)) continue;
      const f = await grow([s], size, FINE_CELLS * 4, { not: mine });
      if (f.full || f.i.length * size * size < EXTRA_M2) { failed++; continue; }
      const each = Math.max(1, Math.floor(f.i.length / 40));
      let on = 0, n = 0;
      for (let k = 0; k < f.i.length; k += each, n++) if (slab(toX(f.i[k], f.j[k], size), toZ(f.i[k], f.j[k], size))) on++;
      if (on >= 0.8 * n) await take(f, false); else failed++;
    }
  }
  function slopeStep(p: Piece, a: number, b: number) { return p.gx * toX(a, b, size) + p.gz * toZ(a, b, size); }

  /** Big and wide enough to be a roof (the middle of it is not at its edge). */
  async function isRoofSized(p: Piece) {
    if (p.cells.length * size * size < EXTRA_M2) return false;
    let edge = 0;
    for (const k of p.cells) for (const [a, b] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) { const q = cellAt(I[k] + a, J[k] + b, Y[k] + slopeStep(p, a, b), 0.15); if (q === undefined || pieces[pieceOf[q]] !== p) edge++; }
    // a strip of width w has its area over half its outline (the turned grid's outline is up to 1.3 times longer)
    return (p.cells.length * size) / (edge / 1.26 / 2) >= EXTRA_WIDE;
  }

  // ---------------------------------------------------------------- what a piece is

  /** Is corrugation modelled: does the surface go up and down every few centimetres, evenly? */
  async function isCorrugated(p: Piece): Promise<boolean> {
    const N = 80, STEP = 0.025;
    let yes = 0, n = 0;
    for (let q = 0; q < 9 && n < 7; q++) {
      const k = p.cells[Math.floor(((q + 0.5) * p.cells.length) / 9)], x = toX(I[k], J[k], size), z = toZ(I[k], J[k], size);
      let seen = false, wavy = false;
      for (const [a, b] of [[1, 0], [0, 1]]) {
        const dx = toX(a, b, 1), dz = toZ(a, b, 1), hs: number[] = [];
        if ((wait = slice.due())) await wait;
        for (let m = 0; m < N; m++) {
          const t = (m - N / 2) * STEP, h = surfaceIn(x + dx * t, z + dz * t, Y[k] + (p.gx * dx + p.gz * dz) * t + 0.2, Y[k] + (p.gx * dx + p.gz * dz) * t - 0.2);
          if (h === null) break;
          hs.push(h);
        }
        if (hs.length < N) continue;
        seen = true;
        const c = (N - 1) / 2, mean = hs.reduce((s, h) => s + h, 0) / N;
        const g = hs.reduce((s, h, m) => s + (m - c) * (h - mean), 0) / ((N * (N * N - 1)) / 12);
        const off = hs.map((h, m) => h - mean - g * (m - c)), sd = Math.sqrt(off.reduce((s, o) => s + o * o, 0) / N);
        if (sd < 0.003 || sd > 0.08) continue;
        let side = 0, turns = 0;
        for (const o of off) if (Math.abs(o) > 0.3 * sd && Math.sign(o) !== side) { if (side) turns++; side = Math.sign(o); }
        if (turns >= 5) wavy = true;
      }
      if (seen) { n++; if (wavy) yes++; }
    }
    return n > 0 && yes > n / 2;
  }

  /** What the drawing and the names say about a piece, looked up at spots all over it. */
  async function saidOf(p: Piece): Promise<{ design: "rcc" | "tin" | null; name: RoofKind | "mixed" | null; other: boolean }> {
    const votes = new Map<string, number>();
    let n = 0, other = 0, drawn = 0, sloped = 0;
    const each = Math.max(1, Math.floor(p.cells.length / 60));
    for (let q = 0; q < p.cells.length; q += each) {
      if ((wait = slice.due())) await wait;
      const k = p.cells[q], part = partAt(toX(I[k], J[k], size), Y[k], toZ(I[k], J[k], size));
      if (!part) continue;
      n++;
      const s = saidBy(part);
      if (s.other) other++;
      if (s.studio) { drawn++; if (s.studio.sloped) sloped++; }
      if (s.name) votes.set(s.name, (votes.get(s.name) ?? 0) + 1);
    }
    const [first, second] = [...votes].sort((a, b) => b[1] - a[1]);
    const name = !first || first[1] < 0.6 * n ? (second ? "mixed" : null) : second && second[1] > 0.2 * n ? "mixed" : first[0];
    const steep = Math.hypot(p.gx, p.gz) >= SPLIT;
    // the drawing's words, when what is drawn is what is there
    const design = n && drawn > 0.7 * n && (sloped > drawn / 2 || !steep) ? (sloped > drawn / 2 ? "tin" : "rcc") : null;
    return { design, name: name as RoofKind | "mixed" | null, other: other > n / 2 };
  }
  function saidBy(part: ShadingEngine["parts"][number]) {
    let s = said.get(part);
    if (!s) {
      s = { studio: studioPart(part.mesh), name: kindByNames(part.mesh, holdsPanels), other: isNeighbour(part.mesh) };
      said.set(part, s);
    }
    return s;
  }
  function holdsPanels(o: THREE.Object3D) {
    if (!withPanels) {
      withPanels = new Set();
      for (const { mesh, from, to } of engine.parts) {
        let any = false;
        for (let k = from; k < to && !any; k++) any = skip[k] === 1;
        if (any) for (let q: THREE.Object3D | null = mesh; q && !withPanels.has(q); q = q.parent) withPanels.add(q);
      }
    }
    return withPanels.has(o);
  }

  /** Is there a smooth surface, level or sloped (not a tree), within 4 m overhead? */
  function underSlab(x: number, y: number, z: number) {
    ray.origin.set(x, y, z); ray.direction.copy(UP);
    const c = engine.castRay(ray, 4, past);
    if (!c) return false;
    const t = c.tri * 9, [ux, uy, uz, vx, vy, vz] = [tris[t + 3] - tris[t], tris[t + 4] - tris[t + 1], tris[t + 5] - tris[t + 2], tris[t + 6] - tris[t], tris[t + 7] - tris[t + 1], tris[t + 8] - tris[t + 2]];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (Math.abs(ny) < 0.7 * Math.hypot(nx, ny, nz)) return false;
    let on = 0;
    for (const d of [S, 2 * S]) for (const [a, b] of [[d, 0], [-d, 0], [0, d], [0, -d]]) {
      ray.origin.set(x + a, y, z + b);
      const h = engine.castRay(ray, 6, past);
      if (h && Math.abs(h.distance - c.distance + (nx * a + nz * b) / ny) < 0.015) on++;
    }
    return on >= 4; // near the slab's corner half of them miss it
  }

  /** Is there a storey under a surface (a roof), or nothing (the ground)? */
  async function isRaised(f: Surface): Promise<boolean> {
    const step = Math.max(1, Math.floor(f.i.length / 40));
    let hits = 0, n = 0;
    for (let k = 0; k < f.i.length; k += step, n++) {
      ray.origin.set(toX(f.i[k], f.j[k], f.size), f.y[k] - 1.8, toZ(f.i[k], f.j[k], f.size)); ray.direction.copy(DOWN);
      if (engine.castRay(ray, 80)) hits++;
    }
    if (hits >= n / 2) return true;
    if (f.i.length * f.size ** 2 < 3) return false; // too small to be the roof in any case
    // a building drawn without floors: its walls go down from the surface's edge
    if (!uprights) {
      uprights = [];
      for (let k = 0; k < count; k++) {
        if (k % 1024 === 0) { const w = slice.due(); if (w) await w; }
        const t = k * 9;
        if (Math.max(tris[t + 1], tris[t + 4], tris[t + 7]) - Math.min(tris[t + 1], tris[t + 4], tris[t + 7]) < 0.8) continue;
        const nx = (tris[t + 4] - tris[t + 1]) * (tris[t + 8] - tris[t + 2]) - (tris[t + 5] - tris[t + 2]) * (tris[t + 7] - tris[t + 1]);
        const ny = (tris[t + 5] - tris[t + 2]) * (tris[t + 6] - tris[t]) - (tris[t + 3] - tris[t]) * (tris[t + 8] - tris[t + 2]);
        const nz = (tris[t + 3] - tris[t]) * (tris[t + 7] - tris[t + 1]) - (tris[t + 4] - tris[t + 1]) * (tris[t + 6] - tris[t]);
        const twice = Math.hypot(nx, ny, nz);
        if (twice > 0.2 && Math.abs(ny) < 0.2 * twice) uprights.push({ t, m2: twice / 2 });
      }
    }
    let walls = 0;
    const r = Math.ceil(1 / f.size);
    for (const { t, m2 } of uprights) {
      const w = slice.due();
      if (w) await w;
      const low = Math.min(tris[t + 1], tris[t + 4], tris[t + 7]);
      const x = (tris[t] + tris[t + 3] + tris[t + 6]) / 3, z = (tris[t + 2] + tris[t + 5] + tris[t + 8]) / 3;
      const i = Math.round((x * cT + z * sT) / f.size), j = Math.round((-x * sT + z * cT) / f.size);
      let q: number | undefined;
      for (let a = -r; a <= r && q === undefined; a++) for (let b = -r; b <= r && q === undefined; b++) q = f.at.get(key(i + a, j + b));
      if (q === undefined || low > f.y[q] - 1.8 || Math.max(tris[t + 1], tris[t + 4], tris[t + 7]) < f.y[q] - 1) continue;
      walls += m2;
      if (walls > 4) return true;
    }
    return false;
  }
}

const r1 = (x: number) => Math.round(x * 10) / 10 + 0; // (+ 0: no minus zero)

/** Smallest height of a triangle: how narrow it is. */
function triWidth(t: ArrayLike<number>, i: number) {
  const ax = t[i + 3] - t[i], ay = t[i + 4] - t[i + 1], az = t[i + 5] - t[i + 2];
  const bx = t[i + 6] - t[i], by = t[i + 7] - t[i + 1], bz = t[i + 8] - t[i + 2];
  const twice = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
  const long = Math.max(Math.hypot(ax, ay, az), Math.hypot(bx, by, bz), Math.hypot(bx - ax, by - ay, bz - az));
  return long > 0 ? twice / long : 0;
}

/**
 * Of the narrow triangles under the panels, those of thin members (legs, purlins, rafters): the faces of a round tank
 * are narrow too, but the tank's other side is far away. Judged for each piece of joined triangles.
 */
async function thinMembers(engine: ShadingEngine, narrow: number[], slice: Slicer): Promise<number[]> {
  const t = engine.triangles;
  const parent = narrow.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const corner = new Map<number, number>();
  const cm = (x: number) => (Math.round(x * 100) + 65536) % 131072;
  for (let k = 0; k < narrow.length; k++) {
    if (k % 256 === 0) { const w = slice.due(); if (w) await w; }
    for (let c = narrow[k] * 9; c < narrow[k] * 9 + 9; c += 3) {
      const id = (cm(t[c]) * 131072 + cm(t[c + 1])) * 131072 + cm(t[c + 2]);
      const q = corner.get(id);
      if (q === undefined) corner.set(id, k); else parent[find(k)] = find(q);
    }
  }
  const pieceOf = new Map<number, number>();
  const pieces = new Map<number, number[]>();
  narrow.forEach((tri, k) => { const p = find(k); pieceOf.set(tri, p); const l = pieces.get(p); if (l) l.push(tri); else pieces.set(p, [tri]); });
  const out: number[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), ray = new THREE.Ray();
  for (const [id, list] of pieces) {
    const w = slice.due();
    if (w) await w;
    let thick = 0, thin = 0;
    const step = Math.max(1, Math.floor(list.length / 12));
    for (let k = 0; k < list.length; k += step) {
      const i = list[k] * 9;
      a.set(t[i], t[i + 1], t[i + 2]); b.set(t[i + 3], t[i + 4], t[i + 5]); c.set(t[i + 6], t[i + 7], t[i + 8]);
      n.subVectors(b, a).cross(ray.origin.subVectors(c, a));
      if (n.lengthSq() < 1e-12) continue;
      n.normalize();
      const mid = a.add(b).add(c).divideScalar(3);
      let other = Infinity;
      for (const s of [1, -1]) {
        ray.direction.copy(n).multiplyScalar(s);
        ray.origin.copy(mid).addScaledVector(ray.direction, 1e-3);
        const h = engine.castRay(ray, 5);
        if (h && pieceOf.get(h.tri) === id) other = Math.min(other, h.distance);
      }
      if (other === Infinity) continue;
      if (other > 0.25) thick++; else thin++;
    }
    if (thick <= thin) for (const q of list) out.push(q);
  }
  return out;
}

/** Which part of the model a triangle belongs to. */
function partOf(engine: ShadingEngine, tri: number) {
  const l = engine.parts;
  let a = 0, b = l.length - 1;
  while (a < b) { const m = (a + b) >> 1; if (l[m].to <= tri) a = m + 1; else b = m; }
  return l[a];
}

/** Slope of the plane through points, by sums taken around their middle; null when they lie in a line. */
function planeOf(n: number, mx: number, mz: number, my: number, xx: number, xz: number, zz: number, xy: number, zy: number): [number, number] | null {
  const A = xx - (mx * mx) / n, B = xz - (mx * mz) / n, C = zz - (mz * mz) / n, P = xy - (mx * my) / n, Q = zy - (mz * my) / n, det = A * C - B * B;
  return n < 4 || det < 1e-3 * A * C || det <= 0 ? null : [(P * C - Q * B) / det, (A * Q - B * P) / det];
}

/**
 * Splits a surface into its slopes: a terrace that runs into a shed, the sides of a ridge. Each cell gets the slope of
 * what is within 0.7 m around it (corrugation evened out); the slopes most cells have are the surfaces, and every cell
 * goes to the nearest of them. Slopes less than 3° apart, and all that count as level, are one.
 */
async function splitBySlope(I: number[], J: number[], Y: number[], size: number, toX: (i: number, j: number, s: number) => number, toZ: (i: number, j: number, s: number) => number, slice: Slicer): Promise<{ cells: number[]; gx: number; gz: number }[]> {
  const n = I.length, all = I.map((_, k) => k);
  let wait: Promise<void> | null;
  const fit = (cells: number[]): [number, number] => {
    // around the first cell, so big coordinates do not eat the precision
    const x0 = toX(I[cells[0]], J[cells[0]], size), z0 = toZ(I[cells[0]], J[cells[0]], size), y0 = Y[cells[0]], s = [0, 0, 0, 0, 0, 0, 0, 0];
    for (const k of cells) { const x = toX(I[k], J[k], size) - x0, z = toZ(I[k], J[k], size) - z0, y = Y[k] - y0; s[0] += x; s[1] += z; s[2] += y; s[3] += x * x; s[4] += x * z; s[5] += z * z; s[6] += x * y; s[7] += z * y; }
    return planeOf(cells.length, s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]) ?? [0, 0];
  };
  const one = () => { const [gx, gz] = fit(all); return [{ cells: all, gx, gz }]; };
  if (n * size * size < 2 * EXTRA_M2) return one();
  let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity;
  for (let k = 0; k < n; k++) { i0 = Math.min(i0, I[k]); i1 = Math.max(i1, I[k]); j0 = Math.min(j0, J[k]); j1 = Math.max(j1, J[k]); }
  const R = Math.max(2, Math.round(0.7 / size)), w = i1 - i0 + 1 + 2 * R;
  const place = new Int32Array(w * (j1 - j0 + 1 + 2 * R)).fill(-1), id = (k: number) => (J[k] - j0 + R) * w + I[k] - i0 + R;
  for (let k = 0; k < n; k++) place[id(k)] = k;
  const GX = new Float64Array(n), GZ = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    if (k % 64 === 0 && (wait = slice.due())) await wait;
    let c = 0, mx = 0, mz = 0, my = 0, xx = 0, xz = 0, zz = 0, xy = 0, zy = 0;
    const at = id(k);
    for (let b = -R; b <= R; b++) for (let a = -R; a <= R; a++) {
      const q = place[at + b * w + a];
      if (q < 0) continue;
      const x = toX(a, b, size), z = toZ(a, b, size), y = Y[q] - Y[k];
      c++; mx += x; mz += z; my += y; xx += x * x; xz += x * z; zz += z * z; xy += x * y; zy += z * y;
    }
    const g = planeOf(c, mx, mz, my, xx, xz, zz, xy, zy);
    GX[k] = g ? g[0] : NaN; GZ[k] = g ? g[1] : NaN;
  }
  // the slopes most cells have
  const left = new Uint8Array(n).fill(1), few = Math.max(0.02 * n, 3 / (size * size));
  let found: { gx: number; gz: number; n: number }[] = [];
  for (let round = 0; round < 8; round++) {
    if ((wait = slice.due())) await wait;
    const bins = new Map<number, number>();
    let top = -1, most = 0;
    for (let k = 0; k < n; k++) if (left[k] && !Number.isNaN(GX[k])) {
      const b = (Math.round(GX[k] / 0.02) + 500) * 1001 + Math.round(GZ[k] / 0.02) + 500, c = (bins.get(b) ?? 0) + 1;
      bins.set(b, c);
      if (c > most) { most = c; top = b; }
    }
    if (top < 0) break;
    let gx = (Math.floor(top / 1001) - 500) * 0.02, gz = ((top % 1001) - 500) * 0.02, c = 0;
    for (let pass = 0; pass < 2; pass++) {
      let sx = 0, sz = 0;
      c = 0;
      for (let k = 0; k < n; k++) if (left[k] && Math.hypot(GX[k] - gx, GZ[k] - gz) < 0.035) { c++; sx += GX[k]; sz += GZ[k]; if (pass) left[k] = 0; }
      if (!c) break;
      gx = sx / c; gz = sz / c;
    }
    if (c < few) break;
    found.push({ gx, gz, n: c });
  }
  for (let again = true; again;) {
    again = false;
    for (let a = 0; a < found.length && !again; a++) for (let b = a + 1; b < found.length && !again; b++) {
      const p = found[a], q = found[b];
      if (Math.hypot(p.gx - q.gx, p.gz - q.gz) >= SPLIT && !(Math.hypot(p.gx, p.gz) < LEVEL && Math.hypot(q.gx, q.gz) < LEVEL)) continue;
      const m = p.n + q.n;
      found = found.filter((x) => x !== q && x !== p).concat({ gx: (p.gx * p.n + q.gx * q.n) / m, gz: (p.gz * p.n + q.gz * q.n) / m, n: m });
      again = true;
    }
  }
  if (found.length < 2) return one();
  const label = new Int32Array(n);
  for (let k = 0; k < n; k++) {
    let far = Infinity;
    label[k] = -1;
    found.forEach((f, q) => { const d = Math.hypot(GX[k] - f.gx, GZ[k] - f.gz); if (d < far) { far = d; label[k] = q; } });
  }
  // small islands (beside a crease or an edge) belong to what is around them
  const seen = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    if (seen[k]) continue;
    if ((wait = slice.due())) await wait;
    const isle = [k], round = new Map<number, number>();
    seen[k] = 1;
    for (let q = 0; q < isle.length; q++) for (const d of [1, -1, w, -w]) {
      const o = place[id(isle[q]) + d];
      if (o < 0) continue;
      if (label[o] === label[k]) { if (!seen[o]) { seen[o] = 1; isle.push(o); } } else round.set(label[o], (round.get(label[o]) ?? 0) + 1);
    }
    if (isle.length * size * size >= 3 || !round.size) continue;
    const to = [...round].sort((a, b) => b[1] - a[1])[0][0];
    for (const q of isle) label[q] = to;
  }
  // a narrow strip is a crease, not a surface: around it both slopes were seen at once. Its cells go to the side whose
  // plane they lie on; those on neither (where the surface began to run onto a steeper one) are let go
  const m2 = found.map(() => 0), edge = found.map(() => 0);
  for (let k = 0; k < n; k++) { m2[label[k]] += size * size; for (const d of [1, -1, w, -w]) { const o = place[id(k) + d]; if (o < 0 || label[o] !== label[k]) edge[label[k]] += size / 1.26; } }
  const strip = found.map((_, q) => m2[q] / (edge[q] / 2) < 1.2);
  if (strip.some(Boolean) && !strip.every(Boolean)) {
    const to = new Int32Array(n).fill(-2);
    for (let k = 0; k < n; k++) if (strip[label[k]]) {
      if (k % 16 === 0 && (wait = slice.due())) await wait;
      const sum = new Map<number, [number, number]>();
      for (let b = -2 * R; b <= 2 * R; b++) for (let a = -2 * R; a <= 2 * R; a++) {
        const i = I[k] - i0 + R + a, j = J[k] - j0 + R + b;
        if (i < 0 || j < 0 || i >= w || (j + 1) * w > place.length) continue;
        const o = place[j * w + i];
        if (o < 0 || strip[label[o]]) continue;
        const f = found[label[o]], t = sum.get(label[o]) ?? [0, 0];
        t[0] += Y[o] - f.gx * toX(a, b, size) - f.gz * toZ(a, b, size); t[1]++;
        sum.set(label[o], t);
      }
      let far = 0.05;
      to[k] = -1;
      for (const [q, [y, c]] of sum) if (Math.abs(y / c - Y[k]) < far) { far = Math.abs(y / c - Y[k]); to[k] = q; }
    }
    for (let k = 0; k < n; k++) if (to[k] > -2) label[k] = to[k];
  }
  const groups = found.map((_, q) => all.filter((k) => label[k] === q)).filter((g) => g.length);
  return groups.map((cells) => { const [gx, gz] = fit(cells); return { cells, gx, gz }; });
}

/** Taking the cells with (i + m·j) divisible by `every` spreads them evenly for this m: the closest two are farthest apart. */
function evenLattice(every: number) {
  let best = 1, far = 0;
  for (let m = 1; m <= every; m++) {
    let near = Infinity;
    for (let j = 0; j <= every; j++) for (let i = -every; i <= every; i++) {
      if ((i || j) && (((i + m * j) % every) + every) % every === 0) near = Math.min(near, i * i + j * j);
    }
    if (near > far) { far = near; best = m; }
  }
  return best;
}

/** The panels' own glass: at points spread over every panel, what the year's direct sun on it loses to anything. */
async function panelSurface(engine: ShadingEngine, sun: { dir: THREE.Vector3; w: number }[], slice: Slicer, areaOf: (p: Panel) => number): Promise<ShadeArea["panels"]> {
  const { panels } = engine;
  const per = Math.max(1, Math.min(16, Math.floor(MAX_PANEL_POINTS / panels.length)));
  const each = Math.ceil(panels.length / MAX_PANEL_POINTS);
  const sums = SHADE_CLASSES.map(() => 0);
  let looked = 0;
  const ray = new THREE.Ray();
  for (let q = 0; q < panels.length; q += each) {
    const p = panels[q], n = p.samples.length / 3;
    for (let k = 0; k < per; k++) {
      const wait = slice.due();
      if (wait) await wait;
      const s = Math.floor(((k + 0.5) * n) / per) * 3;
      const nx = p.sampleNormals[s], ny = p.sampleNormals[s + 1], nz = p.sampleNormals[s + 2];
      let lost = 0, total = 0;
      for (const { dir: d, w } of sun) {
        const on = nx * d.x + ny * d.y + nz * d.z;
        // the panel's own back is no shade: that sun is not on its surface at any site
        if (on <= 0.01 || w <= 0) continue;
        const share = on * (w / d.y); // each month counts the same, as on the roof
        total += share;
        ray.origin.set(p.samples[s] + nx * 0.02, p.samples[s + 1] + ny * 0.02, p.samples[s + 2] + nz * 0.02);
        ray.direction.copy(d);
        if (engine.blocked(ray)) lost += share;
      }
      const m2 = areaOf(p) / per;
      looked += m2;
      const loss = total ? lost / total : 1;
      SHADE_CLASSES.forEach((pct, i) => { if (inShadeClass(loss, pct)) sums[i] += m2; });
    }
  }
  if (!looked) return null;
  const total = panels.reduce((t, p) => t + areaOf(p), 0), scale = total / looked;
  return { totalM2: r1(total), classes: SHADE_CLASSES.map((pct, i) => ({ pct, m2: r1(sums[i] * scale) })) };
}
