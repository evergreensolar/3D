// SketchUp-style drawing in plan: lines that split where they cross, closed loops that become faces (with
// holes, e.g. the ring between a roof edge and its inward offset), inward offset of a face, and push/pull of
// a face into a solid (parapet wall, mumty, raised slab, any obstruction). Metres, x = east, z = south.
import type { Pt } from "./types";

export interface SketchLine { id: string; a: Pt; b: Pt }
/** A face pulled up into a block: its footprint (with holes) from `base` (m above the roof, or ground) up by `h`. */
export interface Solid {
  id: string; name: string; outline: Pt[]; holes: Pt[][]; h: number; onRoof: boolean;
  /** Where its bottom stands, m above the ground, when it was drawn on top of another block (stacked). */
  base?: number;
  /** Colour of the block (concrete, brick, tin sheet …). */
  color?: string;
  /** Its own sloped top (one part of a roof split in two: one side down to the east, the other to the west …). */
  roof?: { slopeDeg: number; downBearing: number } | null;
}
/** A dimension kept on the drawing (SketchUp's Dimension tool): the distance between two points. */
/** A saved dimension. `ya` / `yb`: the heights of its ends (m) when it was drawn on the 3D model (e.g. up a pillar);
 *  without them it lies on the plan (on the roof / ground under it). */
export interface SketchDim { id: string; a: Pt; b: Pt; ya?: number; yb?: number }
/** The true length of a dimension: with its heights when it has them. */
export const dimLen = (x: SketchDim): number => Math.hypot(x.b[0] - x.a[0], x.b[1] - x.a[1], (x.yb ?? 0) - (x.ya ?? 0));
/** A guide line (Protractor / Tape measure): dashed, endless, not part of the model; points snap to it. Through a, towards b. */
export interface SketchGuide { id: string; a: Pt; b: Pt }
/** A text label on the drawing (SketchUp's Text tool): a note pinned to a point. */
export interface SketchLabel { id: string; at: Pt; text: string }
export interface Sketch { lines: SketchLine[]; solids: Solid[]; dims?: SketchDim[]; guides?: SketchGuide[]; labels?: SketchLabel[] }
export interface Face { key: string; outline: Pt[]; holes: Pt[][]; area: number }

const EPS = 1e-4; // 0.1 mm
const r3 = (v: number) => Math.round(v * 1000) / 1000;
export const rp = (p: Pt): Pt => [r3(p[0]), r3(p[1])];
const key = (p: Pt) => `${r3(p[0])},${r3(p[1])}`;
const same = (a: Pt, b: Pt) => Math.abs(a[0] - b[0]) < 1e-3 && Math.abs(a[1] - b[1]) < 1e-3;
export const newId = () => Math.random().toString(36).slice(2, 10);

export function signedArea(poly: Pt[]) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) { const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % poly.length]; a += x1 * z2 - x2 * z1; }
  return a / 2;
}

export function inside(p: Pt, poly: Pt[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

/** Inside the face (in its outline and in none of its holes). */
export const inFace = (p: Pt, f: { outline: Pt[]; holes: Pt[][] }) => inside(p, f.outline) && !f.holes.some((h) => inside(p, h));

/** Where segment ab meets segment cd: parameters along ab and cd, or null. */
function cross(a: Pt, b: Pt, c: Pt, d: Pt): { t: number; u: number } | null {
  const rx = b[0] - a[0], rz = b[1] - a[1], sx = d[0] - c[0], sz = d[1] - c[1];
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) return null;
  const qx = c[0] - a[0], qz = c[1] - a[1];
  const t = (qx * sz - qz * sx) / den, u = (qx * rz - qz * rx) / den;
  const tl = EPS / (Math.hypot(rx, rz) || 1), ul = EPS / (Math.hypot(sx, sz) || 1);
  return t >= -tl && t <= 1 + tl && u >= -ul && u <= 1 + ul ? { t: Math.min(1, Math.max(0, t)), u: Math.min(1, Math.max(0, u)) } : null;
}

/** Closest point on segment ab to p, and the distance. */
export function onSegment(p: Pt, a: Pt, b: Pt) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  const q: Pt = [a[0] + t * dx, a[1] + t * dz];
  return { q, t, dist: Math.hypot(p[0] - q[0], p[1] - q[1]) };
}

const collinearOverlap = (a: Pt, b: Pt, c: Pt, d: Pt) => onSegment(c, a, b).dist < 1e-3 && onSegment(d, a, b).dist < 1e-3;

/** Splits a segment at the given parameters (0..1). */
function splitAt(a: Pt, b: Pt, ts: number[]): [Pt, Pt][] {
  const pts = [0, ...ts.filter((t) => t > 1e-6 && t < 1 - 1e-6).sort((x, y) => x - y), 1].map((t) => rp([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]));
  const out: [Pt, Pt][] = [];
  for (let i = 0; i < pts.length - 1; i++) if (!same(pts[i], pts[i + 1])) out.push([pts[i], pts[i + 1]]);
  return out;
}

/**
 * Adds a line, splitting it and the lines it crosses or touches, as SketchUp does, so closed loops become faces.
 * Returns the new list (the input is not changed).
 */
export function addLine(lines: SketchLine[], a0: Pt, b0: Pt): SketchLine[] {
  const a = rp(a0), b = rp(b0);
  if (same(a, b)) return lines;
  const cutNew: number[] = [];
  const out: SketchLine[] = [];
  for (const l of lines) {
    // the same line drawn again, or a piece of an existing line: keep the existing one, drop the overlap
    if (collinearOverlap(l.a, l.b, a, b) && collinearOverlap(a, b, l.a, l.b)) return lines;
    const ts: number[] = [];
    if (collinearOverlap(l.a, l.b, a, b) || collinearOverlap(a, b, l.a, l.b)) {
      // overlapping collinear: split both at each other's ends
      for (const p of [a, b]) { const s = onSegment(p, l.a, l.b); if (s.dist < 1e-3) ts.push(s.t); }
      for (const p of [l.a, l.b]) { const s = onSegment(p, a, b); if (s.dist < 1e-3) cutNew.push(s.t); }
    } else {
      const x = cross(l.a, l.b, a, b);
      if (x) { ts.push(x.t); cutNew.push(x.u); }
    }
    const parts = splitAt(l.a, l.b, ts);
    parts.forEach(([p, q], i) => out.push({ id: i === 0 ? l.id : newId(), a: p, b: q }));
  }
  for (const [p, q] of splitAt(a, b, cutNew)) {
    if (out.some((l) => (same(l.a, p) && same(l.b, q)) || (same(l.a, q) && same(l.b, p)))) continue;
    out.push({ id: newId(), a: p, b: q });
  }
  return out;
}

/** Removes one line; lines left hanging are kept (as in SketchUp). */
export const eraseLine = (lines: SketchLine[], id: string) => lines.filter((l) => l.id !== id);

/** All corner points of the drawing (for snapping). */
export function endpoints(lines: SketchLine[]): Pt[] {
  const m = new Map<string, Pt>();
  for (const l of lines) { m.set(key(l.a), l.a); m.set(key(l.b), l.b); }
  return [...m.values()];
}

/** Closed regions of the drawing: each bounded face, with the loops inside it as holes. */
export function faces(lines: SketchLine[]): Face[] {
  // graph without dangling ends
  const pts = new Map<string, Pt>();
  let adj = new Map<string, Set<string>>();
  for (const l of lines) {
    const ka = key(l.a), kb = key(l.b);
    if (ka === kb) continue;
    pts.set(ka, l.a); pts.set(kb, l.b);
    if (!adj.has(ka)) adj.set(ka, new Set());
    if (!adj.has(kb)) adj.set(kb, new Set());
    adj.get(ka)!.add(kb); adj.get(kb)!.add(ka);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const [k, s] of adj) if (s.size < 2) { for (const n of s) adj.get(n)?.delete(k); adj.delete(k); changed = true; }
  }
  adj = new Map([...adj].filter(([, s]) => s.size >= 2));
  const angle = (from: string, to: string) => { const a = pts.get(from)!, b = pts.get(to)!; return Math.atan2(b[1] - a[1], b[0] - a[0]); };
  const sorted = new Map<string, string[]>();
  for (const [k, s] of adj) sorted.set(k, [...s].sort((x, y) => angle(k, x) - angle(k, y)));
  // walk every directed edge once, always taking the next edge clockwise from the one we arrived on
  const used = new Set<string>();
  const cycles: Pt[][] = [];
  for (const [u, ns] of sorted) for (const v of ns) {
    if (used.has(`${u}>${v}`)) continue;
    const cyc: Pt[] = [];
    let a = u, b = v, guard = 0;
    while (!used.has(`${a}>${b}`) && guard++ < 100000) {
      used.add(`${a}>${b}`);
      cyc.push(pts.get(a)!);
      const around = sorted.get(b)!;
      const i = around.indexOf(a);
      const next = around[(i - 1 + around.length) % around.length];
      a = b; b = next;
    }
    if (cyc.length >= 3) cycles.push(cyc);
  }
  const bounded = cycles.filter((c) => signedArea(c) > 1e-6).map((c) => ({ outline: c, holes: [] as Pt[][], area: signedArea(c) }));
  const outer = cycles.filter((c) => signedArea(c) < -1e-6).map((c) => [...c].reverse());
  // the outer boundary of a separate group of lines is a hole of the smallest face around it
  for (const o of outer) {
    const probe = o[0];
    const host = bounded
      .filter((f) => f.area > signedArea(o) + 1e-6 && inside(probe, f.outline) && !o.some((q) => f.outline.some((w) => same(w, q))))
      .sort((x, y) => x.area - y.area)[0];
    if (host) host.holes.push(o);
  }
  // a hole that sits inside another hole of the same face belongs to the inner face instead
  for (const f of bounded) f.holes = f.holes.filter((h, i) => !f.holes.some((g, j) => j !== i && signedArea(g) > signedArea(h) && inside(h[0], g)));
  return bounded.map((f) => ({ key: faceKey(f.outline), outline: f.outline, holes: f.holes, area: f.area - f.holes.reduce((t, h) => t + signedArea(h), 0) }));
}

/** Stable id of a loop (same corners in any order and direction). */
export function faceKey(outline: Pt[]) { return outline.map(key).sort().join(";"); }

/** The face under a point: the smallest one that holds it. */
export function faceAt(fs: Face[], p: Pt): Face | null {
  return fs.filter((f) => inFace(p, f)).sort((a, b) => a.area - b.area)[0] ?? null;
}

/** Polygon moved inward (positive distance) or outward, every side by the same distance (mitred corners). */
export function offsetPolygon(poly: Pt[], dist: number): Pt[] | null {
  const n = poly.length;
  if (n < 3) return null;
  const s = signedArea(poly) > 0 ? 1 : -1; // inward normal side
  const lines = poly.map((a, i) => {
    const b = poly[(i + 1) % n];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    // the left normal of a positive-area loop points inward
    const nx = (-dz / l) * s, nz = (dx / l) * s;
    return { p: [a[0] + nx * dist, a[1] + nz * dist] as Pt, d: [dx, dz] as Pt };
  });
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const L1 = lines[(i - 1 + n) % n], L2 = lines[i];
    const den = L1.d[0] * L2.d[1] - L1.d[1] * L2.d[0];
    if (Math.abs(den) < 1e-9) { out.push(L2.p); continue; }
    const qx = L2.p[0] - L1.p[0], qz = L2.p[1] - L1.p[1];
    const t = (qx * L2.d[1] - qz * L2.d[0]) / den;
    out.push(rp([L1.p[0] + L1.d[0] * t, L1.p[1] + L1.d[1] * t]));
  }
  // an inward offset larger than the shape turns it inside out
  if (Math.sign(signedArea(out)) !== Math.sign(signedArea(poly)) || Math.abs(signedArea(out)) < 1e-6) return null;
  return out;
}

/** Adds a closed loop of lines. */
export function addLoop(lines: SketchLine[], loop: Pt[]): SketchLine[] {
  let out = lines;
  for (let i = 0; i < loop.length; i++) out = addLine(out, loop[i], loop[(i + 1) % loop.length]);
  return out;
}

/** Rectangle from one corner to the opposite one, sides along east–west and north–south. */
export const rectLoop = (a: Pt, b: Pt): Pt[] => [rp(a), rp([b[0], a[1]]), rp(b), rp([a[0], b[1]])];

/** The block pulled from this face (same footprint and number of holes), if any. */
export const solidOf = (solids: Solid[], f: { outline: Pt[]; holes: Pt[][] }) => {
  const k = faceKey(f.outline);
  return solids.find((s) => faceKey(s.outline) === k && s.holes.length === f.holes.length) ?? null;
};

/** Push/pull: the solid on this face (same footprint), changed or new; height 0 removes it. A new one stands at `base` when given (on top of another block). */
export function pushPull(solids: Solid[], f: Face, h: number, onRoof: boolean, name = "Wall / block", base?: number): Solid[] {
  const i = solids.findIndex((s) => faceKey(s.outline) === f.key && s.holes.length === f.holes.length);
  if (Math.abs(h) < 0.005) return i >= 0 ? solids.filter((_, k) => k !== i) : solids;
  const s: Solid = i >= 0 ? { ...solids[i], h: r3(h) } : { id: newId(), name, outline: f.outline.map(rp), holes: f.holes.map((x) => x.map(rp)), h: r3(h), onRoof, ...(base != null ? { base: r3(base) } : {}) };
  return i >= 0 ? solids.map((x, k) => (k === i ? s : x)) : [...solids, s];
}

/** Line from `from` to the point nearest `towards`, at an exact length. */
export function lineTo(from: Pt, towards: Pt, len: number): Pt {
  const dx = towards[0] - from[0], dz = towards[1] - from[1], l = Math.hypot(dx, dz);
  return l < 1e-9 ? rp([from[0] + len, from[1]]) : rp([from[0] + (dx / l) * len, from[1] + (dz / l) * len]);
}

/** Distance from a point to the face's boundary, positive inside. */
export function depthInside(p: Pt, outline: Pt[]) {
  let m = Infinity;
  for (let i = 0; i < outline.length; i++) m = Math.min(m, onSegment(p, outline[i], outline[(i + 1) % outline.length]).dist);
  return inside(p, outline) ? m : -m;
}

/** Two polygons overlap (edges cross, or one holds the other). */
export function polygonsOverlap(a: Pt[], b: Pt[]) {
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    const x = cross(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length]);
    if (x && x.t > 1e-6 && x.t < 1 - 1e-6 && x.u > 1e-6 && x.u < 1 - 1e-6) return true;
  }
  const mid = (p: Pt[]): Pt => [p.reduce((t, q) => t + q[0], 0) / p.length, p.reduce((t, q) => t + q[1], 0) / p.length];
  return inside(mid(a), b) || inside(mid(b), a) || a.some((p) => inside(p, b)) || b.some((p) => inside(p, a));
}

/** A structure's corners touch a solid (not just sit in one of its holes, e.g. inside a parapet ring). */
export function hitsSolid(corners: Pt[], s: Solid) {
  if (s.h <= 0.02) return false;
  if (s.holes.some((h) => corners.every((p) => inside(p, h)))) return false;
  return polygonsOverlap(corners, s.outline);
}

export const emptySketch = (): Sketch => ({ lines: [], solids: [] });
export const dimId = () => newId();
/** Colours for drawn blocks. */
export const BLOCK_COLORS: { name: string; hex: string }[] = [
  { name: "Concrete", hex: "#e9e4d8" }, { name: "Brick", hex: "#b4613f" }, { name: "Tin sheet", hex: "#9aa5b1" },
  { name: "Steel", hex: "#6b7280" }, { name: "Wood", hex: "#a0703c" }, { name: "Glass", hex: "#93c5fd" }, { name: "Green", hex: "#6b8e23" },
];

/** Circle as a loop of straight sides (SketchUp draws circles with 24 sides by default). */
export function circleLoop(c: Pt, r: number, sides = 24): Pt[] {
  return Array.from({ length: sides }, (_, i) => rp([c[0] + r * Math.cos((2 * Math.PI * i) / sides), c[1] + r * Math.sin((2 * Math.PI * i) / sides)]));
}

/** A regular polygon (SketchUp's Polygon tool): centre, one corner towards `towards`, `sides` sides (3 to 64). */
export function polygonLoop(c: Pt, towards: Pt, r: number, sides: number): Pt[] {
  const n = Math.max(3, Math.min(64, Math.round(sides)));
  const a0 = Math.atan2(towards[1] - c[1], towards[0] - c[0]);
  return Array.from({ length: n }, (_, i) => rp([c[0] + r * Math.cos(a0 + (2 * Math.PI * i) / n), c[1] + r * Math.sin(a0 + (2 * Math.PI * i) / n)]));
}

/**
 * 2-point arc (SketchUp's Arc): from a to b, bulging `bulge` m away from the chord (+ = to the left going a → b).
 * Returned as the points along it (a and b included), about one side every 7.5°.
 */
export function arcPoints(a: Pt, b: Pt, bulge: number): Pt[] {
  const cx = b[0] - a[0], cz = b[1] - a[1], c = Math.hypot(cx, cz);
  if (c < 1e-6 || Math.abs(bulge) < 1e-4) return [rp(a), rp(b)];
  const s = Math.abs(bulge), r = (c * c / 4 + s * s) / (2 * s);
  const nx = -cz / c, nz = cx / c, sg = Math.sign(bulge); // left normal of a → b
  const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
  const off = r - s; // centre is on the other side of the chord from the bulge
  const ox = mx - sg * nx * off, oz = mz - sg * nz * off;
  const ta = Math.atan2(a[1] - oz, a[0] - ox), tb = Math.atan2(b[1] - oz, b[0] - ox);
  const mid = Math.atan2(mz + sg * nz * s - oz, mx + sg * nx * s - ox);
  // sweep from a to b through the bulge point
  let sweep = tb - ta;
  const norm = (v: number) => ((v % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const through = (sw: number) => { const t = norm(mid - ta); return sw > 0 ? t <= sw + 1e-9 : t >= norm(2 * Math.PI + sw) - 1e-9 || t === 0; };
  sweep = norm(sweep);
  if (!through(sweep)) sweep -= 2 * Math.PI;
  const n = Math.max(4, Math.ceil(Math.abs(sweep) / (Math.PI / 24)));
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) { const t = ta + (sweep * i) / n; pts.push(rp([ox + r * Math.cos(t), oz + r * Math.sin(t)])); }
  pts[0] = rp(a); pts[n] = rp(b);
  return pts;
}

/** Signed distance of p from the line a → b (+ = to the left). */
export function sideOf(a: Pt, b: Pt, p: Pt) {
  const cx = b[0] - a[0], cz = b[1] - a[1], c = Math.hypot(cx, cz) || 1;
  return (cx * (p[1] - a[1]) - cz * (p[0] - a[0])) / c;
}

/** Rotated rectangle (SketchUp's Rotated Rectangle): base edge a → b, then `width` m to one side (+ = left). */
export function rotRectLoop(a: Pt, b: Pt, width: number): Pt[] {
  const cx = b[0] - a[0], cz = b[1] - a[1], c = Math.hypot(cx, cz) || 1;
  const nx = (-cz / c) * width, nz = (cx / c) * width;
  return [rp(a), rp(b), rp([b[0] + nx, b[1] + nz]), rp([a[0] + nx, a[1] + nz])];
}

/** Lines along a list of points (an arc, an open shape). */
export function addPolyline(lines: SketchLine[], pts: Pt[]): SketchLine[] {
  let out = lines;
  for (let i = 1; i < pts.length; i++) if (!same(pts[i - 1], pts[i])) out = addLine(out, pts[i - 1], pts[i]);
  return out;
}

/** The angle at `v` from the arm towards `a` to the arm towards `b`, in degrees, 0–180. */
export function angleAt(v: Pt, a: Pt, b: Pt) {
  const t1 = Math.atan2(a[1] - v[1], a[0] - v[0]), t2 = Math.atan2(b[1] - v[1], b[0] - v[0]);
  let d = Math.abs(t2 - t1) * 180 / Math.PI;
  if (d > 180) d = 360 - d;
  return Math.round(d * 10) / 10;
}

/** Protractor: the direction at `v`, `deg` degrees from the base arm (towards `base`), on the side of `side`. */
export function protractorPoint(v: Pt, base: Pt, side: Pt, deg: number): Pt {
  const t0 = Math.atan2(base[1] - v[1], base[0] - v[0]);
  const sg = sideOf(v, base, side) >= 0 ? 1 : -1; // + = to the left of v → base
  const t = t0 + sg * (deg * Math.PI) / 180;
  return rp([v[0] + Math.cos(t), v[1] + Math.sin(t)]);
}

/** Where p falls on an endless guide line (and how far from it). */
export function onGuide(p: Pt, g: { a: Pt; b: Pt }) {
  const dx = g.b[0] - g.a[0], dz = g.b[1] - g.a[1], l2 = dx * dx + dz * dz || 1;
  const t = ((p[0] - g.a[0]) * dx + (p[1] - g.a[1]) * dz) / l2;
  const q: Pt = [g.a[0] + t * dx, g.a[1] + t * dz];
  return { q, dist: Math.hypot(p[0] - q[0], p[1] - q[1]) };
}
export const guideId = () => newId();

/**
 * Moves the given corners to new places, with every line and block corner on them (SketchUp's Move / Rotate:
 * lines joined to a moved corner stretch to follow it). Lines are re-joined, so new crossings split as usual.
 */
export function moveCorners(s: Sketch, corners: Pt[], to: (p: Pt) => Pt): Sketch {
  const set = new Set(corners.map(key));
  const m = (p: Pt): Pt => (set.has(key(p)) ? rp(to(p)) : p);
  let lines: SketchLine[] = [];
  for (const l of s.lines) lines = addLine(lines, m(l.a), m(l.b));
  const solids = s.solids.map((x) => ({ ...x, outline: x.outline.map(m), holes: x.holes.map((h) => h.map(m)) }));
  return { ...s, lines, solids };
}

/**
 * Everything joined to these points: the lines reachable through shared ends (the whole drawn shape — e.g. a
 * room with a rounded top and a narrow part under it), with all their corners. Move / Rotate pick this when a
 * face is clicked, so the shape turns as one piece instead of one face turning while its neighbours stretch.
 */
export function connectedShape(lines: SketchLine[], start: Pt[]): { corners: Pt[]; lineIds: string[] } {
  const adj = new Map<string, SketchLine[]>();
  for (const l of lines) for (const p of [l.a, l.b]) { const k = key(p); if (!adj.has(k)) adj.set(k, []); adj.get(k)!.push(l); }
  const seen = new Set<string>(), used = new Set<string>(), corners: Pt[] = [];
  const todo = start.map((p) => p);
  while (todo.length) {
    const p = todo.pop()!, k = key(p);
    if (seen.has(k)) continue;
    seen.add(k); corners.push(p);
    for (const l of adj.get(k) ?? []) {
      used.add(l.id);
      for (const q of [l.a, l.b]) if (!seen.has(key(q))) todo.push(q);
    }
  }
  return { corners, lineIds: lines.filter((l) => used.has(l.id)).map((l) => l.id) };
}

/** Turns p about c by `deg` degrees (positive = clockwise as seen on the plan, north up). */
export function rotateAbout(p: Pt, c: Pt, deg: number): Pt {
  const a = (deg * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a), x = p[0] - c[0], z = p[1] - c[1];
  return [c[0] + x * cs - z * sn, c[1] + x * sn + z * cs];
}

/** The line nearest p within tol, if any. */
export function lineAt(lines: SketchLine[], p: Pt, tol: number): SketchLine | null {
  let best: { l: SketchLine; d: number } | null = null;
  for (const l of lines) { const d = onSegment(p, l.a, l.b).dist; if (d < tol && (!best || d < best.d)) best = { l, d }; }
  return best?.l ?? null;
}

/** A point surely inside the face (not in a hole): its centre when that is inside, else just in from an edge. */
export function interiorPoint(f: { outline: Pt[]; holes: Pt[][] }): Pt {
  const o = f.outline, c: Pt = [o.reduce((t, q) => t + q[0], 0) / o.length, o.reduce((t, q) => t + q[1], 0) / o.length];
  if (inFace(c, f)) return c;
  for (const step of [0.02, 0.005, 0.001]) for (let i = 0; i < o.length; i++) {
    const a = o[i], b = o[(i + 1) % o.length], m: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    for (const sg of [1, -1]) { const p: Pt = [m[0] - (dz / l) * step * sg, m[1] + (dx / l) * step * sg]; if (inFace(p, f)) return p; }
  }
  return c;
}

/** Copies of the lines (and pulled blocks) that lie wholly on the given corners, placed by `to` (SketchUp's Move/Rotate + Ctrl). */
export function copyCorners(s: Sketch, corners: Pt[], to: (p: Pt) => Pt): Sketch {
  const set = new Set(corners.map(key));
  const on = (p: Pt) => set.has(key(p));
  let lines = s.lines;
  for (const l of s.lines) if (on(l.a) && on(l.b)) lines = addLine(lines, to(l.a), to(l.b));
  const extra = s.solids.filter((x) => x.outline.every(on) && x.holes.every((h) => h.every(on)))
    .map((x) => ({ ...x, id: newId(), outline: x.outline.map((p) => rp(to(p))), holes: x.holes.map((h) => h.map((p) => rp(to(p)))) }));
  return { ...s, lines, solids: [...s.solids, ...extra] };
}

/** Deletes a shape (Select + Delete): the block on this footprint and the edges of its outline that no other face uses. */
export function deleteShape(s: Sketch, f: { outline: Pt[]; holes: Pt[][] }): Sketch {
  const ek = (a: Pt, b: Pt) => [key(a), key(b)].sort().join("|");
  const ring = (r: Pt[]) => r.map((p, i) => ek(p, r[(i + 1) % r.length]));
  const mine = new Set(ring(f.outline));
  const k = faceKey(f.outline);
  const shared = new Set(faces(s.lines).filter((g) => !(g.key === k && g.holes.length === f.holes.length)).flatMap((g) => [g.outline, ...g.holes].flatMap(ring)));
  return {
    ...s,
    lines: s.lines.filter((l) => !(mine.has(ek(l.a, l.b)) && !shared.has(ek(l.a, l.b)))),
    solids: s.solids.filter((x) => !(faceKey(x.outline) === k && x.holes.length === f.holes.length)),
  };
}
