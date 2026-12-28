// What lies under the panels, from the 3D model alone: which triangles are the panels themselves (glass, backsheet,
// frame), and the roof surface below each panel. Used for the mounting and the heights (layout.ts) and by the
// shade-free area (shade-area.ts), so both tell a roof from a part of the module in the same way.
//
// A module's backsheet and a tin sheet close under the glass look alike from above: both are flat and both end a ray
// a few centimetres down. They differ in where they end: a module's part ends at the module's outline, a roof goes on.
import * as THREE from "three";
import type { ShadingEngine } from "./shading";
import { PANEL_SHAPE, type Panel } from "./panels";
import { minAreaRect } from "./rect";
import { FLUSH_MAX_M } from "@/lib/engineering/bifacial";

/** A panel's outline as a rectangle on its plane: centre, the two directions, half sizes, half diagonal. */
export interface Rect { c: THREE.Vector3; u: THREE.Vector3; w: THREE.Vector3; n: THREE.Vector3; a: number; b: number; r: number }

export function rectOf(p: Panel): Rect | null {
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
export class PanelIndex {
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

/** A module's parts reach from here above its glass to here below it (frame, backsheet), m. */
const ABOVE = 0.03, SLAB = 0.07;
/** A module drawn as a thicker block: looked at down to here, m. */
const DEEP = 0.35;
/** Parts of the module may stand out of the glass outline by this much (the frame), m. */
const LIP = 0.04;
/** Glass drawn (or found by its material) smaller than the module: its body or back may stand out by this much, m. */
const RIM = 0.15;
/** A body, not a sheet: at least this thick, m. */
const BODY = 0.015;

/**
 * The triangles that are the panels themselves, one mark for each triangle of the engine. Everything that lies inside a
 * panel's outline and close to its glass, but not what goes on beyond the outline: a sheet drawn with small triangles
 * (joined to others outside), roof tiles (the same shapes cross the outline elsewhere). In steps, for a caller that
 * shares its thread.
 */
export function* ownPartsSteps(engine: ShadingEngine, panels: Panel[], rects: (Rect | null)[], index: PanelIndex, of: number[]): Generator<void, Uint8Array> {
  const t = engine.triangles, count = Math.floor(t.length / 9);
  const own = new Uint8Array(count);
  const v = new THREE.Vector3(), b = index.box;
  // per panel: the triangles inside its outline, and those near it that go on beyond it
  const inside = new Map<number, number[]>(), beyond = new Map<number, number[]>();
  const push = (m: Map<number, number[]>, i: number, k: number) => { const l = m.get(i); if (l) l.push(k); else m.set(i, [k]); };
  /** Shapes (the three side lengths) of small triangles that cross a panel's outline close under its glass. */
  const crossing = new Set<number>();
  /** Triangles close under one panel or several, none of it further than RIM beyond their glass. */
  const close: number[] = [];
  const isClose = (x: number, y: number, z: number) => index.some(x, z, (r) => {
    v.set(x, y, z).sub(r.c);
    const h = v.dot(r.n);
    return h <= ABOVE && h >= -SLAB && Math.abs(v.dot(r.u)) <= r.a + RIM && Math.abs(v.dot(r.w)) <= r.b + RIM;
  });
  for (let k = 0; k < count; k++) {
    if (k % 512 === 0) yield;
    const q = k * 9;
    if (Math.max(t[q], t[q + 3], t[q + 6]) < b.x0 || Math.min(t[q], t[q + 3], t[q + 6]) > b.x1 || Math.max(t[q + 2], t[q + 5], t[q + 8]) < b.z0 || Math.min(t[q + 2], t[q + 5], t[q + 8]) > b.z1) continue;
    if (isClose(t[q], t[q + 1], t[q + 2]) && isClose(t[q + 3], t[q + 4], t[q + 5]) && isClose(t[q + 6], t[q + 7], t[q + 8])) close.push(k);
    const isIn = index.some(t[q], t[q + 2], (r, i) => {
      for (let c = 0; c < 9; c += 3) {
        v.set(t[q + c], t[q + c + 1], t[q + c + 2]).sub(r.c);
        const h = v.dot(r.n);
        if (h > ABOVE || h < -DEEP || Math.abs(v.dot(r.u)) > r.a + LIP || Math.abs(v.dot(r.w)) > r.b + LIP) return false;
      }
      push(inside, i, k);
      return true;
    });
    if (isIn) continue;
    let crosses = false;
    const seen: number[] = [];
    for (let c = 0; c < 9; c += 3) index.some(t[q + c], t[q + c + 2], (r, i) => {
      v.set(t[q + c], t[q + c + 1], t[q + c + 2]).sub(r.c);
      const h = v.dot(r.n), x = r.a - Math.abs(v.dot(r.u)), y = r.b - Math.abs(v.dot(r.w));
      if (h > ABOVE || h < -DEEP || x < -LIP || y < -LIP) return false;
      if (!seen.includes(i)) { seen.push(i); push(beyond, i, k); }
      if (x > 0.05 && y > 0.05) crosses = true;
      return false;
    });
    if (crosses) for (const s of shapesOf(t, q)) crossing.add(s);
  }
  for (const [i, list] of inside) {
    yield;
    const r = index.rects[i], p = panels[of[i]];
    // pieces of joined triangles
    const parent = list.map((_, k) => k);
    const find = (k: number): number => { while (parent[k] !== k) k = parent[k] = parent[parent[k]]; return k; };
    const corner = new Map<number, number>();
    list.forEach((k, m) => { for (let c = 0; c < 9; c += 3) { const id = place(t, k * 9 + c), w = corner.get(id); if (w === undefined) corner.set(id, m); else parent[find(m)] = find(w); } });
    interface Part { list: number[]; glass: number; m2: number; like: number; top: number; low: number; box: Box; ends: Set<number>; endBox: Box }
    const parts = new Map<number, Part>();
    const glass = new Set<number>();
    for (let q = 0; q + 8 < p.tris.length; q += 9) glass.add(place([(p.tris[q] + p.tris[q + 3] + p.tris[q + 6]) / 3, (p.tris[q + 1] + p.tris[q + 4] + p.tris[q + 7]) / 3, (p.tris[q + 2] + p.tris[q + 5] + p.tris[q + 8]) / 3], 0, 0.004));
    list.forEach((k, m) => {
      const id = find(m), q = k * 9;
      let part = parts.get(id);
      if (!part) parts.set(id, part = { list: [], glass: 0, m2: 0, like: 0, top: -Infinity, low: Infinity, box: newBox(), ends: new Set(), endBox: newBox() });
      const m2 = areaOf(t, q);
      part.list.push(k); part.m2 += m2;
      if (crossing.size && crossing.has(shapesOf(t, q, true)[0])) part.like += m2;
      const mid = [(t[q] + t[q + 3] + t[q + 6]) / 3, (t[q + 1] + t[q + 4] + t[q + 7]) / 3, (t[q + 2] + t[q + 5] + t[q + 8]) / 3];
      if (glass.has(place(mid, 0, 0.004)) || onGlass(p, mid)) part.glass += m2;
      for (let c = 0; c < 9; c += 3) {
        v.set(t[q + c], t[q + c + 1], t[q + c + 2]).sub(r.c);
        const h = v.dot(r.n);
        part.top = Math.max(part.top, h); part.low = Math.min(part.low, h);
        grow(part.box, v.dot(r.u), v.dot(r.w));
      }
    });
    // where a piece is joined to something beyond the outline
    for (const k of beyond.get(i) ?? []) for (let c = 0; c < 9; c += 3) {
      const id = place(t, k * 9 + c), m = corner.get(id);
      if (m === undefined) continue;
      const part = parts.get(find(m))!;
      if (part.ends.has(id)) continue;
      part.ends.add(id);
      v.set(t[k * 9 + c], t[k * 9 + c + 1], t[k * 9 + c + 2]).sub(r.c);
      grow(part.endBox, v.dot(r.u), v.dot(r.w));
    }
    for (const x of parts.values()) {
      const isGlass = x.glass >= 0.5 * x.m2 || x.glass >= 0.5 * p.area;
      const goesOn = x.ends.size >= 4 && x.endBox.u1 - x.endBox.u0 > 0.8 * r.a && x.endBox.w1 - x.endBox.w0 > 0.8 * r.b;
      const whole = x.box.u1 - x.box.u0 > 1.7 * r.a && x.box.w1 - x.box.w0 > 1.7 * r.b;
      if (isGlass || (!goesOn && x.like < 0.5 * x.m2 && (x.low >= -SLAB || whole))) for (const k of x.list) own[k] = 1;
    }
  }
  yield* bodies(t, own, close, index);
  return own;
}

/**
 * Bodies and backs that stand out of the glass on them, marked as the panels' own: of one module whose glass is drawn
 * with a rim around it or in halves, or one body under a whole table of glass. A sheet is told from them by going on,
 * by cutting through under a panel, or by being thin and alone.
 */
function* bodies(t: ArrayLike<number>, own: Uint8Array, close: number[], index: PanelIndex): Generator<void> {
  if (!close.some((k) => !own[k])) return;
  const parent = close.map((_, k) => k);
  const find = (k: number): number => { while (parent[k] !== k) k = parent[k] = parent[parent[k]]; return k; };
  const corner = new Map<number, number>(), isClose = new Uint8Array(own.length);
  for (const [m, k] of close.entries()) {
    if (m % 512 === 0) yield;
    isClose[k] = 1;
    for (let c = 0; c < 9; c += 3) { const id = place(t, k * 9 + c), w = corner.get(id); if (w === undefined) corner.set(id, m); else parent[find(m)] = find(w); }
  }
  // joined to something further out: it goes on
  const goesOn = new Set<number>(), b = index.box;
  for (let k = 0; k < own.length; k++) {
    if (k % 512 === 0) yield;
    if (isClose[k]) continue;
    for (let c = k * 9; c < k * 9 + 9; c += 3) {
      if (t[c] < b.x0 || t[c] > b.x1 || t[c + 2] < b.z0 || t[c + 2] > b.z1) continue;
      const m = corner.get(place(t, c));
      if (m !== undefined) goesOn.add(find(m));
    }
  }
  const pieces = new Map<number, number[]>();
  close.forEach((k, m) => { const id = find(m); if (goesOn.has(id)) return; const l = pieces.get(id); if (l) l.push(k); else pieces.set(id, [k]); });
  const v = new THREE.Vector3(), { rects } = index;
  /** How deep each panel's own parts go below its glass: 0 = drawn as glass only. */
  const deep = new Map<number, number>();
  const depth = (i: number) => {
    let d = deep.get(i);
    if (d === undefined) {
      d = 0;
      const r = rects[i];
      for (const k of close) if (own[k]) {
        v.set(t[k * 9], t[k * 9 + 1], t[k * 9 + 2]).sub(r.c);
        if (Math.abs(v.dot(r.u)) <= r.a + LIP && Math.abs(v.dot(r.w)) <= r.b + LIP) for (let c = k * 9; c < k * 9 + 9; c += 3) d = Math.max(d, -v.set(t[c], t[c + 1], t[c + 2]).sub(r.c).dot(r.n));
      }
      deep.set(i, d);
    }
    return d;
  };
  const alone: { list: number[]; long: number; short: number; on: number }[] = [];
  for (const list of pieces.values()) {
    if (list.every((k) => own[k])) continue;
    yield;
    // measured in the directions of a panel it is close to
    const q0 = list[0] * 9;
    let ref: Rect | null = null;
    index.some(t[q0], t[q0 + 2], (r) => {
      const h = v.set(t[q0], t[q0 + 1], t[q0 + 2]).sub(r.c).dot(r.n);
      if (h > ABOVE || h < -SLAB || Math.abs(v.dot(r.u)) > r.a + RIM || Math.abs(v.dot(r.w)) > r.b + RIM) return false;
      ref = r;
      return true;
    });
    const r = ref as Rect | null;
    if (!r) continue;
    const box = newBox();
    let top = -Infinity, low = Infinity;
    for (const k of list) for (let c = k * 9; c < k * 9 + 9; c += 3) {
      const h = v.set(t[c], t[c + 1], t[c + 2]).sub(r.c).dot(r.n);
      top = Math.max(top, h); low = Math.min(low, h);
      grow(box, v.dot(r.u), v.dot(r.w));
    }
    const long = Math.max(box.u1 - box.u0, box.w1 - box.w0), short = Math.min(box.u1 - box.u0, box.w1 - box.w0);
    if (long < 2 * r.a - LIP || short < 2 * r.b - LIP) continue; // smaller than one panel: a rail, a tile
    // the glass on it: every panel it reaches lies on it with its whole outline
    const glass = newBox(), on: number[] = [];
    let cut = false;
    rects.forEach((x, i) => {
      if (x.n.dot(r.n) < 0.995) return;
      v.copy(x.c).sub(r.c);
      const h = v.dot(r.n), cu = v.dot(r.u), cw = v.dot(r.w);
      if (h < low - ABOVE || h > top + SLAB) return;
      const eu = Math.abs(x.u.dot(r.u)) * x.a + Math.abs(x.w.dot(r.u)) * x.b, ew = Math.abs(x.u.dot(r.w)) * x.a + Math.abs(x.w.dot(r.w)) * x.b;
      const over = Math.min(Math.min(cu + eu, box.u1) - Math.max(cu - eu, box.u0), Math.min(cw + ew, box.w1) - Math.max(cw - ew, box.w0));
      if (over < 0.05) return;
      if (cu - eu < box.u0 - LIP || cu + eu > box.u1 + LIP || cw - ew < box.w0 - LIP || cw + ew > box.w1 + LIP) cut = true;
      on.push(i); grow(glass, cu - eu, cw - ew); grow(glass, cu + eu, cw + ew);
    });
    if (cut || !on.length || glass.u0 - box.u0 > RIM || box.u1 - glass.u1 > RIM || glass.w0 - box.w0 > RIM || box.w1 - glass.w1 > RIM) continue;
    // a slab right behind the glass: one flat face at its top, one at its bottom, the thickness of a module between them
    let level = 0, faces = 0;
    for (const k of list) {
      const q = k * 9, m2 = areaOf(t, q), hs = [0, 3, 6].map((c) => v.set(t[q + c], t[q + c + 1], t[q + c + 2]).sub(r.c).dot(r.n));
      if (Math.max(...hs) - Math.min(...hs) > 0.004) continue; // a side
      level += m2;
      if (hs[0] > top - 0.004 || hs[0] < low + 0.004) faces += m2;
    }
    const slab = top - low >= BODY && top > -0.012 && level > 0 && faces > 0.95 * level;
    const mark = () => { for (const k of list) own[k] = 1; };
    if (long > PANEL_SHAPE.maxLong || short > PANEL_SHAPE.maxShort) { if (slab && on.every((i) => depth(i) < BODY)) mark(); } // a whole table's body
    else if (slab) mark();
    else alone.push({ list, long, short, on: on[0] });
  }
  // thin backs: the same one again under another panel, each under its own
  for (const x of alone) if (alone.some((y) => y.on !== x.on && Math.abs(y.long - x.long) < 0.01 && Math.abs(y.short - x.short) < 0.01)) for (const k of x.list) own[k] = 1;
}

interface Box { u0: number; u1: number; w0: number; w1: number }
const newBox = (): Box => ({ u0: Infinity, u1: -Infinity, w0: Infinity, w1: -Infinity });
const grow = (b: Box, u: number, w: number) => { b.u0 = Math.min(b.u0, u); b.u1 = Math.max(b.u1, u); b.w0 = Math.min(b.w0, w); b.w1 = Math.max(b.w1, w); };
/** A position as one number: the same corner of two triangles gives the same one. */
function place(t: ArrayLike<number>, i: number, step = 0.002) {
  const at = (x: number) => (Math.round(x / step) + 65536 * 64) % 131072;
  return (at(t[i]) * 131072 + at(t[i + 1])) * 131072 + at(t[i + 2]);
}
/** Does a spot lie on one of the panel's own top triangles? */
function onGlass(p: Panel, m: number[]) {
  for (let q = 0; q + 8 < p.tris.length; q += 9) {
    let near = true;
    for (let k = 0; k < 3 && near; k++) near = Math.abs((p.tris[q + k] + p.tris[q + 3 + k] + p.tris[q + 6 + k]) / 3 - m[k]) < 0.004;
    if (near) return true;
  }
  return false;
}
function areaOf(t: ArrayLike<number>, q: number) {
  const ax = t[q + 3] - t[q], ay = t[q + 4] - t[q + 1], az = t[q + 5] - t[q + 2], bx = t[q + 6] - t[q], by = t[q + 7] - t[q + 1], bz = t[q + 8] - t[q + 2];
  return Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) / 2;
}
/** A triangle's shape as a number: its three sides in centimetres. All the ways it may round, or with `one` the nearest. */
function shapesOf(t: ArrayLike<number>, q: number, one = false): number[] {
  const side = (a: number, b: number) => Math.hypot(t[q + a] - t[q + b], t[q + a + 1] - t[q + b + 1], t[q + a + 2] - t[q + b + 2]);
  const s = [side(0, 3), side(3, 6), side(6, 0)].sort((a, b) => a - b).map((x) => Math.min(x, 100));
  if (one) return [s.reduce((k, x) => k * 16384 + Math.round(x * 100), 0)];
  let out = [0];
  for (const x of s) { const r = [...new Set([Math.round(x * 100 - 0.3), Math.round(x * 100 + 0.3)])]; out = out.flatMap((k) => r.map((c) => k * 16384 + c)); }
  return out;
}

/** The surface under a panel: a plane y = y0 + gx·(x − x0) + gz·(z − z0), with (x0, z0) the panel's centre. */
export interface UnderPanel {
  /** Height of the panel's middle above it, m, square to the surface (0 when the glass touches or dips into it). */
  h: number;
  y: number; gx: number; gz: number;
  /** Share of the panel's points with this surface below them. */
  share: number;
}
type Hits = { x: number; z: number; glass: number; hits: { y: number; gx: number; gz: number }[] }[];

/** How far a point may lie off the surface's plane: corrugation and tiles, m. */
const WAVES = 0.05;
/** A surface under this much of a panel is the roof below it: a rail, purlin, cable tray or walkway is under less. */
const BROAD = 0.6;
/** Rays start this much above the glass: a sheet may touch it or stand out of it by a centimetre or two. */
export const DIP = 0.05;

/** This much further down is another surface (the ground, the storey below), not the same roof measured a little off, m. */
const OTHER = 0.3;

export interface Under {
  /** Marks the triangles that are the panels themselves. */
  own: Uint8Array;
  /** The roof, tin shed or ground below each panel of the engine (in its order); null where nothing broad is found. */
  under: (UnderPanel | null)[];
  /**
   * Panels close over a surface that ends where their table ends, with another broad one well below: a small roof, or
   * something drawn behind the panels of a raised structure. The model alone does not tell.
   */
  unsure: boolean[];
}
const cache = new WeakMap<ShadingEngine, Under>();

/** The surfaces below the panels of the engine, worked out once. */
export function surfacesUnder(engine: ShadingEngine): (UnderPanel | null)[] {
  return allUnder(engine).under;
}
export function allUnder(engine: ShadingEngine): Under {
  const steps = surfacesSteps(engine);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** The same in steps, for a caller that shares its thread. */
export function* surfacesSteps(engine: ShadingEngine): Generator<void, Under> {
  const known = cache.get(engine);
  if (known) return known;
  const { panels } = engine;
  const rects: Rect[] = [], of: number[] = [];
  panels.forEach((p, i) => { const r = p.tris.length >= 9 && p.normal.y > 0.05 ? rectOf(p) : null; if (r) { rects.push(r); of.push(i); } });
  const own = rects.length ? yield* ownPartsSteps(engine, panels, rects, new PanelIndex(rects, 1.5 * RIM), of) : new Uint8Array(Math.floor(engine.triangles.length / 9));
  const every = panels.length > 400 ? 2 : 1;
  const hits: Hits[] = [], out: (UnderPanel | null)[] = [];
  for (const p of panels) { yield; const h = p.normal.y > 0.05 ? below(engine, p, own, every) : []; hits.push(h); out.push(broadest(p, h)); }
  // a table stands on one surface: the highest one under most of it. A panel that reaches past the roof's edge, or with
  // only a part of the roof below it, is measured to that roof and not to the ground beside it
  for (const table of tablesOf(panels)) {
    yield;
    if (table.length < 2) continue;
    const on = (i: number, k: number): Plane => { const u = out[k]!, d = panels[k].center, c = panels[i].center; return { y: u.y + u.gx * (c.x - d.x) + u.gz * (c.z - d.z), gx: u.gx, gz: u.gz }; };
    let from = -1;
    const looked: number[] = [];
    for (const k of table) {
      if (!out[k] || out[k]!.share < BROAD || looked.some((q) => Math.abs(on(k, q).y - out[k]!.y) < WAVES && Math.hypot(out[q]!.gx - out[k]!.gx, out[q]!.gz - out[k]!.gz) < 0.03)) continue;
      looked.push(k);
      if (looked.length > 8) break;
      const share = table.reduce((t, i) => t + shareOf(on(i, k), panels[i].center, hits[i]), 0) / table.length;
      if (share >= BROAD && (from < 0 || on(from, k).y > out[from]!.y)) from = k;
    }
    if (from < 0) continue;
    const isOn = (i: number) => !!out[i] && out[i]!.share >= BROAD && out[i]!.y > on(i, from).y - OTHER;
    const good = table.filter(isOn);
    for (const i of table) {
      if (isOn(i)) continue;
      const at = on(i, good.reduce((a, b) => (panels[b].center.distanceToSquared(panels[i].center) < panels[a].center.distanceToSquared(panels[i].center) ? b : a)));
      out[i] = under(at, panels[i], shareOf(at, panels[i].center, hits[i]));
    }
  }
  const result = { own, under: out, unsure: yield* unsureSteps(engine, own, panels, rects, of, out, hits) };
  cache.set(engine, result);
  return result;
}

/** This far beyond a table the surface under it is looked for again, m, and how far off its plane (a ridge falls away). */
const BESIDE = 0.2, OFF = 0.15;

function* unsureSteps(engine: ShadingEngine, own: Uint8Array, panels: Panel[], rects: Rect[], of: number[], under: (UnderPanel | null)[], hits: Hits[]): Generator<void, boolean[]> {
  const out = panels.map(() => false), rectAt = new Map(of.map((p, i) => [p, rects[i]])), v = new THREE.Vector3(), t = engine.triangles;
  const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  for (const table of tablesOf(panels)) {
    yield;
    const close = table.filter((i) => rectAt.has(i) && under[i] && under[i]!.h < FLUSH_MAX_M);
    if (close.length < table.length / 2) continue;
    // another surface under most of it, well below
    const below = close.reduce((n, i) => n + hits[i].filter((s) => { const u = under[i]!, c = panels[i].center, y = u.y + u.gx * (s.x - c.x) + u.gz * (s.z - c.z); return s.hits.some((h) => h.y < y - OTHER); }).length / Math.max(1, hits[i].length), 0) / close.length;
    if (below < BROAD) continue;
    const r = rectAt.get(close[0])!, box = newBox(), mids = close.map((i) => { v.copy(panels[i].center).sub(r.c); return { i, u: v.dot(r.u), w: v.dot(r.w) }; });
    for (const i of table) { const p = panels[i]; for (let c = 0; c + 2 < p.tris.length; c += 3) { v.set(p.tris[c], p.tris[c + 1], p.tris[c + 2]).sub(r.c); grow(box, v.dot(r.u), v.dot(r.w)); } }
    const hit = (a: number, b: number) => {
      const i = mids.reduce((m, x) => (Math.hypot(x.u - a, x.w - b) < Math.hypot(m.u - a, m.w - b) ? x : m)).i, s = under[i]!, c = panels[i].center;
      v.copy(r.c).addScaledVector(r.u, a).addScaledVector(r.w, b);
      ray.origin.set(v.x, s.y + s.gx * (v.x - c.x) + s.gz * (v.z - c.z) + OFF, v.z);
      return engine.castAll(ray, 2 * OFF, own).some(({ tri }) => {
        const q = tri * 9, ax = t[q + 3] - t[q], ay = t[q + 4] - t[q + 1], az = t[q + 5] - t[q + 2], bx = t[q + 6] - t[q], by = t[q + 7] - t[q + 1], bz = t[q + 8] - t[q + 2], ny = az * bx - ax * bz;
        return Math.abs(ny) >= 0.3 * Math.hypot(ay * bz - az * by, ny, ax * by - ay * bx);
      });
    };
    const along = [0.1, 0.3, 0.5, 0.7, 0.9], u = (f: number) => box.u0 + f * (box.u1 - box.u0), w = (f: number) => box.w0 + f * (box.w1 - box.w0);
    const goesOn = [(f: number) => hit(box.u0 - BESIDE, w(f)), (f: number) => hit(box.u1 + BESIDE, w(f)), (f: number) => hit(u(f), box.w0 - BESIDE), (f: number) => hit(u(f), box.w1 + BESIDE)]
      .some((side) => along.filter(side).length >= 3);
    if (!goesOn) for (const i of close) out[i] = true;
  }
  return out;
}

/** Is a triangle a part of the surface found under a panel near it: does it lie on it, not upright? */
export function onSurface(t: ArrayLike<number>, q: number, index: PanelIndex, under: (rect: number) => UnderPanel | null, centre: (rect: number) => THREE.Vector3): boolean {
  const ax = t[q + 3] - t[q], ay = t[q + 4] - t[q + 1], az = t[q + 5] - t[q + 2], bx = t[q + 6] - t[q], by = t[q + 7] - t[q + 1], bz = t[q + 8] - t[q + 2];
  const ny = az * bx - ax * bz;
  if (Math.abs(ny) < 0.6 * Math.hypot(ay * bz - az * by, ny, ax * by - ay * bx)) return false;
  return index.some(t[q], t[q + 2], (_, i) => {
    const u = under(i), c = centre(i);
    if (!u || u.share < BROAD) return false;
    for (let k = 0; k < 9; k += 3) if (Math.abs(t[q + k + 1] - u.y - u.gx * (t[q + k] - c.x) - u.gz * (t[q + k + 2] - c.z)) > 0.04) return false;
    return true;
  });
}

/** Everything level or sloping straight below a panel's points, the panels themselves left out. */
function below(engine: ShadingEngine, p: Panel, own: Uint8Array, every: number): Hits {
  const t = engine.triangles, ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  const out: Hits = [];
  for (let s = 0; s < p.samples.length / 3; s += every) {
    const x = p.samples[s * 3], glass = p.samples[s * 3 + 1], z = p.samples[s * 3 + 2], hits: Hits[number]["hits"] = [];
    ray.origin.set(x, glass + DIP, z);
    for (const hit of engine.castAll(ray, 60, own)) {
      const q = hit.tri * 9;
      const ax = t[q + 3] - t[q], ay = t[q + 4] - t[q + 1], az = t[q + 5] - t[q + 2], bx = t[q + 6] - t[q], by = t[q + 7] - t[q + 1], bz = t[q + 8] - t[q + 2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      if (Math.abs(ny) < 0.3 * Math.hypot(nx, ny, nz)) continue; // an upright face
      hits.push({ y: glass + DIP - hit.distance, gx: -nx / ny, gz: -nz / ny });
      if (hits.length >= 8) break;
    }
    out.push({ x, z, glass, hits });
  }
  return out;
}

interface Plane { y: number; gx: number; gz: number }
const under = (a: Plane, p: Panel, share: number): UnderPanel => ({ ...a, h: Math.max(0, (p.center.y - a.y) / Math.hypot(1, a.gx, a.gz)), share });
const shareOf = (a: Plane, c: THREE.Vector3, hits: Hits) => hits.filter((s) => { const y = a.y + a.gx * (s.x - c.x) + a.gz * (s.z - c.z); return s.hits.some((h) => Math.abs(h.y - y) <= WAVES); }).length / Math.max(1, hits.length);

/**
 * The highest surface that lies under most of the panel. Every hit proposes planes through it (its own slope, the
 * panel's slope, level); of nearly the same ones the best fit counts, with the waves of a sheet evened out.
 */
function broadest(p: Panel, hits: Hits): UnderPanel | null {
  const c = p.center, n = hits.length, glass = { gx: -p.normal.x / p.normal.y, gz: -p.normal.z / p.normal.y };
  const tried = new Set<string>();
  let best: (Plane & { share: number; off: number }) | null = null;
  const plane = (o: Plane) => {
    const id = `${Math.round(o.y / 0.02)},${Math.round(o.gx / 0.02)},${Math.round(o.gz / 0.02)}`;
    if (tried.has(id) || tried.size > 600) return;
    tried.add(id);
    let a = o, share = 0, rough = 0;
    // least squares through the points near it, twice: rails lying on a sheet are left out
    for (let round = 0; round < 3; round++) {
      let m = 0, sum = 0, mx = 0, mz = 0, my = 0, xx = 0, xz = 0, zz = 0, xy = 0, zy = 0;
      for (const s of hits) {
        const dx = s.x - c.x, dz = s.z - c.z, y = a.y + a.gx * dx + a.gz * dz;
        let off = Infinity, at = 0;
        for (const h of s.hits) if (Math.abs(h.y - y) < off) { off = Math.abs(h.y - y); at = h.y; }
        if (off > WAVES) continue;
        m++; sum += off; mx += dx; mz += dz; my += at; xx += dx * dx; xz += dx * dz; zz += dz * dz; xy += dx * at; zy += dz * at;
      }
      share = m / Math.max(1, n); rough = m ? sum / m : 0;
      if (round === 2 || share < 0.25) break;
      const A = xx - (mx * mx) / m, B = xz - (mx * mz) / m, C = zz - (mz * mz) / m, P = xy - (mx * my) / m, Q = zy - (mz * my) / m, det = A * C - B * B;
      if (det < 1e-6) break;
      const gx = (P * C - Q * B) / det, gz = (A * Q - B * P) / det;
      a = { gx, gz, y: (my - gx * mx - gz * mz) / m };
    }
    if (share < 0.25 || Math.hypot(a.gx, a.gz) > 1.2) return;
    const b = best;
    let better = !b;
    if (b) {
      if (share < BROAD || b.share < BROAD) better = share > b.share + 1e-9;
      // close to each other, one of them under much less of the panel: half a sheet and half the rails on it
      else if (Math.abs(a.y - b.y) < 2.5 * WAVES && Math.abs(share - b.share) > 0.1) better = share > b.share;
      else if (Math.abs(a.y - b.y) > 1.6 * WAVES) better = a.y > b.y;
      else better = Math.abs(rough - b.off) > 0.003 ? rough < b.off : a.y > b.y + 1e-4; // one surface, and a rail or its underside
    }
    if (better) best = { ...a, share, off: rough };
  };
  // the points nearest the panel's middle first; a third of them is plenty
  for (let k = 0; k < hits.length; k += 3) for (const h of hits[k].hits) {
    const dx = hits[k].x - c.x, dz = hits[k].z - c.z;
    for (const g of [glass, { gx: 0, gz: 0 }, h]) plane({ y: h.y - g.gx * dx - g.gz * dz, gx: g.gx, gz: g.gz });
  }
  const b = best as (Plane & { share: number }) | null;
  return b ? under({ y: b.y, gx: b.gx, gz: b.gz }, p, b.share) : null;
}

/** Corner points of a panel's top surface. */
export function cornersOf(p: Panel): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i + 2 < p.tris.length; i += 3) {
    const v = new THREE.Vector3(p.tris[i], p.tris[i + 1], p.tris[i + 2]);
    if (!out.some((q) => q.distanceToSquared(v) < 1e-4)) out.push(v);
  }
  return out;
}

/** Panels of one table: the same direction, touching edge to edge (corners within 25 cm). */
export function tablesOf(panels: Panel[], pts = panels.map(cornersOf)): number[][] {
  const boxes = pts.map((ps) => new THREE.Box3().setFromPoints(ps).expandByScalar(0.15));
  const parent = panels.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < panels.length; i++) for (let j = i + 1; j < panels.length; j++) {
    if (panels[i].normal.dot(panels[j].normal) < 0.995 || !boxes[i].intersectsBox(boxes[j])) continue;
    if (pts[i].some((a) => pts[j].some((b) => a.distanceTo(b) < 0.25))) parent[find(i)] = find(j);
  }
  const groups = new Map<number, number[]>();
  panels.forEach((_, i) => { const r = find(i), g = groups.get(r); if (g) g.push(i); else groups.set(r, [i]); });
  return [...groups.values()];
}
