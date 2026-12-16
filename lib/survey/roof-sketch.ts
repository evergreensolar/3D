// Roof sketch for the site-survey phone app (docs/mobile-survey/PLAN.md section 5).
// Pure geometry, no React: the shape is stored the way a surveyor writes it down ("from A, 10.5 m, turn right 90°,
// 6 m …"), so changing one length or one corner moves the rest of the shape with it. All lengths are metres.
//
// Directions: a heading is degrees clockwise from "up" on the sketch (0 = up, 90 = right). A leg's `turn` is the change
// of heading at the corner where it starts (+ = turn right, − = turn left); the first leg's turn is its own heading.

export type Pt = [number, number];

export interface Leg {
  turn: number;
  len: number;
  /** false = length guessed from a free-hand stroke, still to be measured on the roof. */
  measured: boolean;
  /** The engineer typed this corner's angle (or measured it): fitting the shape never changes it. */
  angleSure?: boolean;
}

export type LinkKind = "connect" | "diagonal" | "ridge";
export interface Link { id: string; a: number; b: number; kind: LinkKind; /** Tape length, for a diagonal. */ measured?: number }

export const OBSTACLE_KINDS = ["STAIR", "TANK", "PILLAR", "VENT", "SKYLIGHT", "NEIGHBOUR", "TREE", "BOX", "OTHER"] as const;
export type ObstacleKind = (typeof OBSTACLE_KINDS)[number];
export interface Obstacle { id: string; kind: ObstacleKind; x: number; y: number; w: number; l: number; h: number; round?: boolean }

export interface RoofSketch {
  v: 1;
  start: Pt;
  legs: Leg[];
  closed: boolean;
  /** Tape length of the closing line (last corner back to A), when the engineer measured it. */
  closeLen?: number;
  links: Link[];
  obstacles: Obstacle[];
  /**
   * Where true north is on the sketch: a heading (degrees clockwise from the sketch's "up"). 0 = north is up,
   * 90 = north is to the right. Unset until the engineer sets it (buttons or the phone's compass).
   */
  north?: number;
}

export const emptyRoof = (): RoofSketch => ({ v: 1, start: [0, 0], legs: [], closed: false, links: [], obstacles: [] });

const RAD = Math.PI / 180;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** −180 < a ≤ 180 */
export const norm180 = (a: number) => { let x = ((a % 360) + 360) % 360; if (x > 180) x -= 360; return r3(x); };
export const dirOf = (heading: number): Pt => [Math.sin(heading * RAD), Math.cos(heading * RAD)];
export const headingOf = (a: Pt, b: Pt) => norm180(Math.atan2(b[0] - a[0], b[1] - a[1]) / RAD);
export const dist = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);
export const letter = (i: number) => (i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(65 + Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));
let seq = 0;
export const newId = () => `${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Corner positions: A, then the end of every leg. */
export function points(s: RoofSketch): Pt[] {
  const out: Pt[] = [s.start];
  let h = 0, p = s.start;
  s.legs.forEach((l, i) => {
    h = i === 0 ? l.turn : h + l.turn;
    const d = dirOf(h);
    p = [r3(p[0] + d[0] * l.len), r3(p[1] + d[1] * l.len)];
    out.push(p);
  });
  return out;
}

/** Heading the last leg points to (the direction the joystick starts from). */
export const lastHeading = (s: RoofSketch) => s.legs.reduce((h, l, i) => (i === 0 ? l.turn : h + l.turn), 0);

/** Rebuild legs from corner positions (after a diagonal solve, or for free-hand). Keeps the measured flags given. */
export function legsFrom(pts: Pt[], measured: boolean[] = []): Leg[] {
  const legs: Leg[] = [];
  let prev = 0;
  for (let i = 1; i < pts.length; i++) {
    const h = headingOf(pts[i - 1], pts[i]);
    legs.push({ turn: i === 1 ? h : norm180(h - prev), len: r3(dist(pts[i - 1], pts[i])), measured: measured[i - 1] ?? true });
    prev = h;
  }
  return legs;
}

// ---------------------------------------------------------------- drawing

export function addLeg(s: RoofSketch, turn: number, len: number, measured = true): RoofSketch {
  if (s.closed || !(len > 0)) return s;
  const next = { ...s, legs: [...s.legs, { turn: norm180(turn), len: r3(len), measured }] };
  // Walked back onto A: that last leg is the closing line.
  const pts = points(next);
  if (next.legs.length >= 3 && dist(pts[pts.length - 1], pts[0]) < Math.max(0.05, len * 0.02)) {
    return { ...s, closed: true, closeLen: r3(len) };
  }
  return next;
}

export const undo = (s: RoofSketch): RoofSketch => {
  if (s.obstacles.length && s.closed) return { ...s, obstacles: s.obstacles.slice(0, -1) };
  if (s.links.length) return { ...s, links: s.links.slice(0, -1) };
  if (s.closed) return { ...s, closed: false, closeLen: undefined };
  const n = s.legs.length - 1;
  return { ...s, legs: s.legs.slice(0, -1), links: s.links.filter((k) => k.a <= n && k.b <= n) };
};

export const canClose = (s: RoofSketch) => !s.closed && s.legs.length >= 2;
export const close = (s: RoofSketch, measured?: number): RoofSketch => (canClose(s) ? { ...s, closed: true, closeLen: measured && measured > 0 ? r3(measured) : undefined } : s);

/**
 * The last wall was walked back to corner A but its end missed A on the drawing: make that wall the closing wall
 * (its length kept as the measured closing length). fitCorners then turns the corners so it meets A.
 */
export function connectEnds(s: RoofSketch): RoofSketch {
  if (s.closed || s.legs.length < 3) return s;
  const n = s.legs.length; // index of the loose end
  const last = s.legs[n - 1];
  const links = s.links.map((l) => ({ ...l, a: l.a === n ? 0 : l.a, b: l.b === n ? 0 : l.b })).filter((l) => l.a !== l.b);
  return { ...s, legs: s.legs.slice(0, -1), links, closed: true, closeLen: r3(last.len) };
}

/** How far the loose end is from corner A (null when closed or too short to close). */
export function endGap(s: RoofSketch): number | null {
  if (s.closed || s.legs.length < 3) return null;
  const p = points(s);
  return dist(p[p.length - 1], p[0]);
}

/** Edges as corner index pairs, the closing line last. */
export function edges(s: RoofSketch): [number, number][] {
  const n = s.legs.length + 1;
  const e: [number, number][] = s.legs.map((_, i) => [i, i + 1]);
  if (s.closed && n >= 3) e.push([n - 1, 0]);
  return e;
}
export const edgeLabel = (e: [number, number]) => letter(e[0]) + letter(e[1]);

export function setLegLength(s: RoofSketch, i: number, len: number): RoofSketch {
  if (!(len > 0)) return s;
  if (i === s.legs.length && s.closed) return { ...s, closeLen: r3(len) };
  return { ...s, legs: s.legs.map((l, k) => (k === i ? { ...l, len: r3(len), measured: true } : l)) };
}

/** The angle between the two walls at corner k (90 for a square corner). Corners 1 … legs-1 can be changed. */
export function cornerAngle(s: RoofSketch, k: number): number | null {
  const pts = points(s), n = pts.length;
  if (n < 3) return null;
  if (k >= 1 && k < s.legs.length) return r3(180 - Math.abs(s.legs[k].turn));
  const prev = k === 0 ? (s.closed ? pts[n - 1] : null) : pts[k - 1];
  const next = k === n - 1 ? (s.closed ? pts[0] : null) : pts[k + 1];
  if (!prev || !next) return null;
  const a = headingOf(pts[k], prev), b = headingOf(pts[k], next);
  return r3(Math.abs(norm180(a - b)));
}
export function setCornerAngle(s: RoofSketch, k: number, angle: number): RoofSketch {
  if (k < 1 || k >= s.legs.length || !(angle > 0 && angle < 180)) return s;
  return { ...s, legs: s.legs.map((l, i) => (i === k ? { ...l, turn: r3((l.turn < 0 ? -1 : 1) * (180 - angle)), angleSure: true } : l)) };
}

// ---------------------------------------------------------------- closure check

export interface Closure {
  /** The closing line as the drawing has it. */
  computed: number;
  measured?: number;
  /** |computed − measured|, when measured. */
  miss?: number;
  ok: boolean | null;
  /** Shape area (m²) and the perimeter. */
  area: number;
  perimeter: number;
}
export const TOL_ABS = 0.1, TOL_REL = 0.01;

export function closure(s: RoofSketch): Closure | null {
  if (!s.closed) return null;
  const pts = points(s);
  const computed = r3(dist(pts[pts.length - 1], pts[0]));
  const perimeter = r3(s.legs.reduce((t, l) => t + l.len, 0) + computed);
  const area = r3(Math.abs(polyArea(pts)));
  if (s.closeLen == null) return { computed, ok: null, area, perimeter };
  const miss = r3(Math.abs(computed - s.closeLen));
  return { computed, measured: s.closeLen, miss, ok: miss <= Math.max(TOL_ABS, TOL_REL * perimeter), area, perimeter };
}

export function polyArea(pts: Pt[]) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}

// ---------------------------------------------------------------- links and diagonals

export function addLink(s: RoofSketch, a: number, b: number, kind: LinkKind, measured?: number): RoofSketch {
  const n = s.legs.length + 1;
  if (a === b || a < 0 || b < 0 || a >= n || b >= n) return s;
  if (edges(s).some(([x, y]) => (x === a && y === b) || (x === b && y === a))) return s;
  const rest = s.links.filter((k) => !((k.a === a && k.b === b) || (k.a === b && k.b === a)) || k.kind !== kind);
  return { ...s, links: [...rest, { id: newId(), a, b, kind, measured: measured && measured > 0 ? r3(measured) : undefined }] };
}
export const removeLink = (s: RoofSketch, id: string): RoofSketch => ({ ...s, links: s.links.filter((k) => k.id !== id) });

/** Where two circles meet (0, 1 or 2 points). */
export function circles(c1: Pt, r1: number, c2: Pt, r2: number): Pt[] {
  const d = dist(c1, c2);
  if (d < 1e-9 || d > r1 + r2 + 1e-6 || d < Math.abs(r1 - r2) - 1e-6) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const ux = (c2[0] - c1[0]) / d, uy = (c2[1] - c1[1]) / d;
  const m: Pt = [c1[0] + ux * a, c1[1] + uy * a];
  return h < 1e-9 ? [m] : [[m[0] - uy * h, m[1] + ux * h], [m[0] + uy * h, m[1] - ux * h]];
}

export interface Solve { sketch: RoofSketch; fixed: string[]; failed: string[] }

/**
 * Work the shape out from tape lengths alone (side lengths + diagonals + the closing line), the way surveyors do with
 * triangles: corner k is placed where the circle around k−1 (its side) meets the circle around an earlier corner it has
 * a diagonal to. Of the two crossings, the one nearer the drawn corner wins, so the drawing only has to be roughly right.
 * Corners with no diagonal keep their drawn angle.
 */
export function solve(s: RoofSketch): Solve {
  const drawn = points(s), n = drawn.length;
  const fixed: string[] = [], failed: string[] = [];
  if (n < 3) return { sketch: s, fixed, failed };
  const known = new Map<string, number>();
  const kk = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  for (const l of s.links) if (l.kind === "diagonal" && l.measured) known.set(kk(l.a, l.b), l.measured);
  if (s.closed && s.closeLen) known.set(kk(n - 1, 0), s.closeLen);
  if (!known.size) return { sketch: s, fixed, failed };

  const out: Pt[] = [drawn[0], drawn[1]];
  for (let k = 2; k < n; k++) {
    const side = s.legs[k - 1].len;
    let placed: Pt | null = null;
    for (let j = 0; j < k - 1 && !placed; j++) {
      const r = known.get(kk(j, k));
      if (r == null) continue;
      // Where the drawn corner would land relative to the corners already solved.
      const guess: Pt = [out[k - 1][0] + drawn[k][0] - drawn[k - 1][0], out[k - 1][1] + drawn[k][1] - drawn[k - 1][1]];
      const hits = circles(out[k - 1], side, out[j], r);
      if (!hits.length) { failed.push(letter(j) + letter(k)); continue; }
      placed = hits.reduce((best, p) => (dist(p, guess) < dist(best, guess) ? p : best));
      fixed.push(letter(k));
    }
    if (!placed) {
      // Keep the drawn turn at k−1.
      const hPrev = headingOf(out[k - 2], out[k - 1]);
      const d = dirOf(hPrev + s.legs[k - 1].turn);
      placed = [out[k - 1][0] + d[0] * side, out[k - 1][1] + d[1] * side];
    }
    out.push([r3(placed[0]), r3(placed[1])]);
  }
  const legs = legsFrom(out, s.legs.map((l) => l.measured)).map((l, i) => ({ ...l, len: s.legs[i].len }));
  return { sketch: { ...s, legs }, fixed, failed };
}

/** Which diagonal to ask for next so that every four-sided part is fixed by triangles (A–C, A–D, …). */
export function nextDiagonal(s: RoofSketch): [number, number] | null {
  const n = s.legs.length + 1;
  if (!s.closed || n < 4) return null;
  const has = (a: number, b: number) => s.links.some((l) => l.kind === "diagonal" && l.measured && ((l.a === a && l.b === b) || (l.a === b && l.b === a)));
  for (let k = 2; k < n - 1; k++) if (!has(0, k)) return [0, k];
  return null;
}

// ---------------------------------------------------------------- free-hand

function rdp(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts;
  const a = pts[0], b = pts[pts.length - 1];
  let far = 0, idx = 0;
  const L = dist(a, b) || 1e-9;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d = dist(a, b) < 1e-9 ? dist(a, p) : Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / L;
    if (d > far) { far = d; idx = i; }
  }
  if (far <= eps) return [a, b];
  return [...rdp(pts.slice(0, idx + 1), eps).slice(0, -1), ...rdp(pts.slice(idx), eps)];
}

/** Snap a turn to 0 / ±45 / ±90 / ±135 / 180 when near (90s get the wider window: hands draw those worst). */
export function snapTurn(t: number, tol90 = 15, tol45 = 8): number {
  const n90 = Math.round(t / 90) * 90;
  if (Math.abs(t - n90) <= tol90) return norm180(n90);
  const n45 = Math.round(t / 45) * 45;
  if (Math.abs(t - n45) <= tol45) return norm180(n45);
  return Math.round(t);
}

/**
 * Turn a finger stroke into straight walls: cut it into straight pieces (Ramer–Douglas–Peucker), drop wiggles,
 * snap the turns, square the first line to the grid when near, and close it when it ends near where it started.
 * Lengths come from the stroke and are marked unmeasured: the app then asks for each one in turn.
 */
export function straighten(stroke: Pt[]): RoofSketch | null {
  const clean = stroke.filter((p, i) => i === 0 || dist(p, stroke[i - 1]) > 1e-6);
  if (clean.length < 2) return null;
  let total = 0;
  for (let i = 1; i < clean.length; i++) total += dist(clean[i - 1], clean[i]);
  const xs = clean.map((p) => p[0]), ys = clean.map((p) => p[1]);
  const diag = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  if (total < 1e-6 || diag < 1e-6) return null;
  let pts = rdp(clean, diag * 0.05);
  // Drop very short pieces (a wobble at a corner), keep the ends.
  const minSeg = total * 0.04;
  for (let changed = true; changed && pts.length > 2;) {
    changed = false;
    for (let i = 1; i < pts.length - 1; i++) {
      if (dist(pts[i - 1], pts[i]) < minSeg || dist(pts[i], pts[i + 1]) < minSeg) { pts = [...pts.slice(0, i), ...pts.slice(i + 1)]; changed = true; break; }
    }
  }
  const endGap = dist(pts[0], pts[pts.length - 1]);
  const closed = pts.length >= 4 && endGap < Math.max(diag * 0.18, total * 0.06);
  if (closed) pts = pts.slice(0, -1); // the last piece back to the start becomes the closing line
  if (pts.length < 2) return null;

  // Snap headings: first one to the nearest 45° (90° window wider), then every turn.
  const raw = legsFrom(pts);
  const firstH = snapTurn(raw[0].turn, 12, 6);
  const legs: Leg[] = raw.map((l, i) => ({ turn: i === 0 ? firstH : snapTurn(l.turn), len: r3(l.len), measured: false }));
  // Merge pieces that turned out to be straight on (turn 0 after snapping).
  const merged: Leg[] = [];
  for (const l of legs) {
    if (merged.length && l.turn === 0) merged[merged.length - 1] = { ...merged[merged.length - 1], len: r3(merged[merged.length - 1].len + l.len) };
    else merged.push(l);
  }
  let s: RoofSketch = { ...emptyRoof(), start: pts[0], legs: merged, closed: closed && merged.length >= 2 };
  if (s.closed) s = squareUp(s);
  return s;
}

/**
 * For a closed free-hand shape whose turns are all multiples of 90°, make the drawn lengths agree so that it closes
 * square (the closing line gets the right direction). Only touches unmeasured lengths.
 */
function squareUp(s: RoofSketch): RoofSketch {
  if (!s.legs.every((l) => l.turn % 90 === 0)) return s;
  const pts = points(s), n = pts.length;
  const closeH = headingOf(pts[n - 1], pts[0]);
  const want = Math.round(closeH / 90) * 90;
  // Closing line should be axis-parallel to the grid of this shape: remove the off-axis part from the last
  // leg that runs across it.
  const across = (h: number) => Math.abs(norm180(h - want)) % 180 === 90;
  let h = 0;
  const heads = s.legs.map((l, i) => (h = i === 0 ? l.turn : h + l.turn));
  const d = dirOf(want);
  const gap: Pt = [pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1]];
  const off = gap[0] * d[1] - gap[1] * d[0]; // sideways part of the gap
  for (let i = s.legs.length - 1; i >= 0; i--) {
    if (!across(heads[i])) continue;
    const dir = dirOf(heads[i]);
    const sideways = dir[0] * d[1] - dir[1] * d[0]; // ±1
    const len = s.legs[i].len + off * sideways;
    if (len <= 0.05) return s;
    return { ...s, legs: s.legs.map((l, k) => (k === i ? { ...l, len: r3(len) } : l)) };
  }
  return s;
}

/** Index of the first leg still to be measured (the closing line counts as index legs.length). */
export function nextUnmeasured(s: RoofSketch): number | null {
  const i = s.legs.findIndex((l) => !l.measured);
  return i >= 0 ? i : null;
}

// ---------------------------------------------------------------- placing things

/** Distance from p to the segment a–b. */
export function segDist(p: Pt, a: Pt, b: Pt) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L2 = dx * dx + dy * dy;
  const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

export interface EdgeDist { edge: [number, number]; label: string; d: number }
/** The two nearest walls of the outline and how far p is from each (not two walls that run the same way). */
export function nearestEdges(s: RoofSketch, p: Pt): EdgeDist[] {
  const pts = points(s);
  const all = edges(s).map((e) => ({ edge: e, label: edgeLabel(e), d: r3(segDist(p, pts[e[0]], pts[e[1]])), h: headingOf(pts[e[0]], pts[e[1]]) }));
  all.sort((a, b) => a.d - b.d);
  const first = all[0];
  if (!first) return [];
  const second = all.find((e) => e !== first && Math.abs(Math.abs(norm180(e.h - first.h)) - 90) < 60);
  return [first, ...(second ? [second] : [])].map(({ edge, label, d }) => ({ edge, label, d }));
}

/** The point at d1 from wall e1 and d2 from wall e2, on the same side of each wall as `near`. */
export function placeByDistances(s: RoofSketch, e1: [number, number], d1: number, e2: [number, number], d2: number, near: Pt): Pt | null {
  const pts = points(s);
  const line = (e: [number, number], d: number) => {
    const a = pts[e[0]], b = pts[e[1]];
    const L = dist(a, b);
    if (L < 1e-9) return null;
    let nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
    if ((near[0] - a[0]) * nx + (near[1] - a[1]) * ny < 0) { nx = -nx; ny = -ny; }
    return { p: [a[0] + nx * d, a[1] + ny * d] as Pt, v: [(b[0] - a[0]) / L, (b[1] - a[1]) / L] as Pt };
  };
  const l1 = line(e1, d1), l2 = line(e2, d2);
  if (!l1 || !l2) return null;
  const den = l1.v[0] * l2.v[1] - l1.v[1] * l2.v[0];
  if (Math.abs(den) < 1e-6) return null;
  const t = ((l2.p[0] - l1.p[0]) * l2.v[1] - (l2.p[1] - l1.p[1]) * l2.v[0]) / den;
  return [r3(l1.p[0] + l1.v[0] * t), r3(l1.p[1] + l1.v[1] * t)];
}

/** Nearest corner or point on a wall within `tol` (joystick snapping), else null. */
export function snapPoint(s: RoofSketch, p: Pt, tol: number): { p: Pt; what: "corner" | "wall" } | null {
  const pts = points(s);
  let best: { p: Pt; what: "corner" | "wall"; d: number } | null = null;
  for (const c of pts) { const d = dist(c, p); if (d <= tol && (!best || d < best.d)) best = { p: c, what: "corner", d }; }
  if (best) return { p: best.p, what: best.what };
  for (const [i, j] of edges(s)) {
    const a = pts[i], b = pts[j];
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    if (!L2) continue;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2));
    const q: Pt = [a[0] + t * dx, a[1] + t * dy];
    const d = dist(q, p);
    if (d <= tol && (!best || d < best.d)) best = { p: q, what: "wall", d };
  }
  return best ? { p: [r3(best.p[0]), r3(best.p[1])], what: best.what } : null;
}

export function addObstacle(s: RoofSketch, o: Omit<Obstacle, "id">): RoofSketch {
  return { ...s, obstacles: [...s.obstacles, { ...o, id: newId() }] };
}
export const removeObstacle = (s: RoofSketch, id: string): RoofSketch => ({ ...s, obstacles: s.obstacles.filter((o) => o.id !== id) });
export const obstacleCorners = (o: Obstacle): Pt[] => [[o.x - o.w / 2, o.y - o.l / 2], [o.x + o.w / 2, o.y - o.l / 2], [o.x + o.w / 2, o.y + o.l / 2], [o.x - o.w / 2, o.y + o.l / 2]];

// ---------------------------------------------------------------- rough panel count

export function insideP(p: Pt, poly: Pt[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

export interface Estimate { panels: number; kw: number; usableM2: number }
/**
 * A rough "about N panels" for the customer on the spot: grid of panels (portrait, rows along the longest wall),
 * kept `edgeM` from every wall and clear of obstacles by `gapM`, with a walking gap between rows. Shade not counted.
 */
export function estimatePanels(s: RoofSketch, opts: { panelW?: number; panelL?: number; wp?: number; edgeM?: number; rowGapM?: number; gapM?: number } = {}): Estimate | null {
  if (!s.closed) return null;
  const { panelW = 1.134, panelL = 2.278, wp = 550, edgeM = 0.6, rowGapM = 0.5, gapM = 0.3 } = opts;
  const pts = points(s);
  if (pts.length < 3) return null;
  // Rotate so the longest wall runs along x.
  const es = edges(s);
  const longest = es.reduce((b, e) => (dist(pts[e[0]], pts[e[1]]) > dist(pts[b[0]], pts[b[1]]) ? e : b));
  const ang = Math.atan2(pts[longest[1]][1] - pts[longest[0]][1], pts[longest[1]][0] - pts[longest[0]][0]);
  const rot = (p: Pt): Pt => [p[0] * Math.cos(-ang) - p[1] * Math.sin(-ang), p[0] * Math.sin(-ang) + p[1] * Math.cos(-ang)];
  const poly = pts.map(rot);
  const obs = s.obstacles.map((o) => obstacleCorners({ ...o, w: o.w + 2 * gapM, l: o.l + 2 * gapM }).map(rot));
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const okPt = (p: Pt) => insideP(p, poly) && es.every(([i, j]) => segDist(p, poly[i], poly[j]) >= edgeM - 1e-9);
  const clearOf = (r: Pt[]) => obs.every((o) => {
    const ox = o.map((p) => p[0]), oy = o.map((p) => p[1]);
    const rx = r.map((p) => p[0]), ry = r.map((p) => p[1]);
    return Math.max(...rx) <= Math.min(...ox) || Math.min(...rx) >= Math.max(...ox) || Math.max(...ry) <= Math.min(...oy) || Math.min(...ry) >= Math.max(...oy);
  });
  let best = 0;
  for (const [pw, pl] of [[panelW, panelL], [panelL, panelW]]) {
    // Try a few offsets of the grid; keep the best count.
    for (const fx of [0, 0.33, 0.66]) for (const fy of [0, 0.5]) {
      let count = 0;
      for (let y = y0 + edgeM + fy * (pl + rowGapM); y + pl <= y1 - edgeM + 1e-9; y += pl + rowGapM) {
        for (let x = x0 + edgeM + fx * pw; x + pw <= x1 - edgeM + 1e-9; x += pw) {
          const r: Pt[] = [[x, y], [x + pw, y], [x + pw, y + pl], [x, y + pl]];
          if (r.every(okPt) && okPt([x + pw / 2, y + pl / 2]) && clearOf(r)) count++;
        }
      }
      best = Math.max(best, count);
    }
  }
  return { panels: best, kw: r3((best * wp) / 1000), usableM2: r3(best * panelW * panelL) };
}

// ---------------------------------------------------------------- output

/** What goes into the survey: the current format (roof.edges, roof.diagonals) plus roof.sketch. */
export function toSurvey(s: RoofSketch) {
  const pts = points(s);
  const es = edges(s);
  const lenOf = (e: [number, number], i: number) => (i === s.legs.length ? s.closeLen ?? r3(dist(pts[e[0]], pts[e[1]])) : s.legs[i].len);
  const CORNERS = "ABCDEFGH";
  return {
    edges: es.map((e, i) => ({ label: edgeLabel(e), lengthM: lenOf(e, i) })),
    diagonals: s.links.filter((l) => l.kind === "diagonal" && l.measured).map((l) => ({ from: letter(l.a), to: letter(l.b), lengthM: l.measured! })),
    obstacles: s.obstacles.map((o) => {
      // Position in the current format: from the nearest corner (A … H), along its outgoing wall, then inward.
      let ref: { corner: string; alongEdgeM: number; inwardM: number } | null = null;
      let bestD = Infinity;
      es.forEach(([i, j]) => {
        if (i >= CORNERS.length) return;
        const a = pts[i], b = pts[j], L = dist(a, b);
        if (L < 1e-9) return;
        const u: Pt = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
        const along = (o.x - a[0]) * u[0] + (o.y - a[1]) * u[1];
        const inward = Math.abs((o.x - a[0]) * -u[1] + (o.y - a[1]) * u[0]);
        const d = dist(a, [o.x, o.y]);
        if (along >= 0 && d < bestD) { bestD = d; ref = { corner: CORNERS[i], alongEdgeM: r3(along), inwardM: r3(inward) }; }
      });
      return { kind: o.kind, widthM: o.w, depthM: o.l, heightM: o.h, distanceFromCornerM: ref };
    }),
    sketch: {
      v: 1 as const,
      corners: pts.map((p, i) => ({ label: letter(i), x: p[0], y: p[1] })),
      edges: es.map((e, i) => ({ from: letter(e[0]), to: letter(e[1]), lengthM: lenOf(e, i), measured: i === s.legs.length ? s.closeLen != null : s.legs[i].measured })),
      closed: s.closed,
      links: s.links.map((l) => ({ from: letter(l.a), to: letter(l.b), kind: l.kind, lengthM: l.measured ?? r3(dist(pts[l.a], pts[l.b])) })),
      obstacles: s.obstacles.map(({ id: _id, ...o }) => o),
      /** Heading on the sketch (clockwise from up) that points to true north; null when not set. */
      north: s.north ?? null,
    },
  };
}

/** How far a w × l box (sides along x / y) reaches from its centre towards wall e. */
export function halfExtent(s: RoofSketch, e: [number, number], w: number, l: number) {
  const pts = points(s), a = pts[e[0]], b = pts[e[1]], L = dist(a, b) || 1;
  const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
  return (Math.abs(nx) * w) / 2 + (Math.abs(ny) * l) / 2;
}
/** The two nearest walls and the clear gap from each wall to the edge of a w × l obstacle centred at p. */
export function gaps(s: RoofSketch, p: Pt, w: number, l: number): EdgeDist[] {
  return nearestEdges(s, p).map((e) => ({ ...e, d: r3(Math.max(0, e.d - halfExtent(s, e.edge, w, l))) }));
}
/** Centre of a w × l obstacle that leaves gap g1 to wall e1 and g2 to wall e2 (what a tape measures on the roof). */
export function placeByGaps(s: RoofSketch, e1: [number, number], g1: number, e2: [number, number], g2: number, near: Pt, w: number, l: number): Pt | null {
  return placeByDistances(s, e1, g1 + halfExtent(s, e1, w, l), e2, g2 + halfExtent(s, e2, w, l), near);
}

// ---------------------------------------------------------------- fitting the corners to the tape

export interface FitChange { corner: number; from: number; to: number }
export interface Fit { ok: boolean; sketch: RoofSketch; changes: FitChange[]; maxChange: number; why?: "impossible" | "crossing" | "nothing" }

/** The lengths the shape must have besides its walls: the measured closing wall and measured corner-to-corner lines. */
function targets(s: RoofSketch): { a: number; b: number; len: number }[] {
  const n = s.legs.length + 1;
  const out: { a: number; b: number; len: number }[] = [];
  if (s.closed && s.closeLen) out.push({ a: n - 1, b: 0, len: s.closeLen });
  for (const l of s.links) if (l.measured && (l.kind === "diagonal" || l.kind === "connect")) out.push({ a: l.a, b: l.b, len: l.measured });
  return out;
}

/** Whether two walls of the closed outline cross (a shape that folds over itself). */
export function selfCrossing(pts: Pt[]): boolean {
  const n = pts.length;
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const hit = (p1: Pt, p2: Pt, q1: Pt, q2: Pt) => {
    const d1 = cross(q1, q2, p1), d2 = cross(q1, q2, p2), d3 = cross(p1, p2, q1), d4 = cross(p1, p2, q2);
    return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
  };
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    if (hit(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n])) return true;
  }
  return false;
}

/** Solves the small linear system M x = v (Gaussian elimination with pivoting); null when singular. */
function linSolve(M: number[][], v: number[]): number[] | null {
  const n = v.length, A = M.map((r, i) => [...r, v[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k]; }
  }
  return A.map((r, i) => r[n] / A[i][i]);
}

/**
 * The measured last wall (and any measured corner-to-corner line) does not match the drawing: keep every wall's
 * length exactly and turn the corners as little as possible until it does. Corners whose angle the engineer typed
 * (angleSure) stay as they are. The smallest total change of angle wins (Gauss–Newton, minimum-norm steps), so a
 * shape drawn with square corners stays as square as the tape allows.
 */
export function fitCorners(s: RoofSketch): Fit {
  const want = targets(s);
  const free = s.legs.map((l, i) => i).filter((i) => i >= 1 && !s.legs[i].angleSure);
  const none: Fit = { ok: false, sketch: s, changes: [], maxChange: 0 };
  if (!want.length || !free.length) return { ...none, why: "nothing" };
  // the closing wall can be at most as long as all the other walls together
  if (s.closed && s.closeLen) {
    const all = [...s.legs.map((l) => l.len), s.closeLen], total = all.reduce((t, x) => t + x, 0);
    if (all.some((x) => x >= total - x - 1e-6)) return { ...none, why: "impossible" };
  }
  // unrounded corners: the trial turns below move them by less than a millimetre
  const at = (turns: number[]) => {
    const out: Pt[] = [s.start];
    let h = 0, p = s.start;
    s.legs.forEach((l, i) => { h = i === 0 ? turns[i] : h + turns[i]; const d = dirOf(h); p = [p[0] + d[0] * l.len, p[1] + d[1] * l.len]; out.push(p); });
    return out;
  };
  const resid = (turns: number[]) => { const p = at(turns); return want.map((w) => w.len - dist(p[w.a], p[w.b])); };
  let turns = s.legs.map((l) => l.turn);
  const H = 1e-3;
  for (let it = 0; it < 60; it++) {
    const r = resid(turns);
    if (Math.max(...r.map(Math.abs)) < 5e-4) break;
    // Jacobian: how each constrained length changes when a free corner turns (per degree)
    const J = want.map(() => free.map(() => 0));
    free.forEach((k, j) => {
      const up = [...turns]; up[k] += H;
      const pu = at(up), p0 = at(turns);
      want.forEach((w, i) => { J[i][j] = (dist(pu[w.a], pu[w.b]) - dist(p0[w.a], p0[w.b])) / H; });
    });
    const JJ = want.map((_, i) => want.map((__, k) => J[i].reduce((t, x, j) => t + x * J[k][j], 0) + (i === k ? 1e-9 : 0)));
    const y = linSolve(JJ, r);
    if (!y) break;
    let step = free.map((_, j) => want.reduce((t, __, i) => t + J[i][j] * y[i], 0));
    const big = Math.max(...step.map(Math.abs));
    if (big > 5) step = step.map((d) => (d * 5) / big); // small steps: stay near the drawn shape
    turns = turns.map((t, i) => { const j = free.indexOf(i); return j < 0 ? t : t + step[j]; });
  }
  const r = resid(turns);
  if (Math.max(...r.map(Math.abs)) > 0.005) return { ...none, why: "impossible" };
  const legs = s.legs.map((l, i) => ({ ...l, turn: r3(norm180(turns[i])) }));
  if (legs.some((l, i) => i >= 1 && Math.abs(l.turn) >= 179)) return { ...none, why: "impossible" };
  const next = { ...s, legs };
  const pts = points(next);
  if (s.closed && selfCrossing(pts)) return { ...none, why: "crossing" };
  const changes: FitChange[] = [];
  const corners = s.legs.length + 1;
  for (let k = 0; k < corners; k++) {
    const from = cornerAngle(s, k), to = cornerAngle(next, k);
    if (from != null && to != null && Math.abs(from - to) >= 0.05) changes.push({ corner: k, from, to });
  }
  return { ok: true, sketch: next, changes, maxChange: changes.reduce((m, c) => Math.max(m, Math.abs(c.to - c.from)), 0) };
}

// ---------------------------------------------------------------- north

/** North as a heading on the sketch, 0 ≤ n < 360. */
export const setNorth = (s: RoofSketch, heading: number | null): RoofSketch => {
  if (heading == null) { const { north: _n, ...rest } = s; return rest; }
  return { ...s, north: r3((((heading % 360) + 360) % 360)) };
};

/**
 * North from the phone's compass held along wall A→B: the wall points to compass bearing `bearing` (0 = north,
 * clockwise), and on the sketch it points to heading h. North on the sketch is then h − bearing.
 */
export function northFromWall(s: RoofSketch, bearing: number, wall = 0): number | null {
  const p = points(s);
  if (p.length < 2 || wall + 1 >= p.length) return null;
  const h = headingOf(p[wall], p[wall + 1]);
  return r3((((h - bearing) % 360) + 360) % 360);
}

/** Compass point a sketch heading faces: "N", "NE" … (for labels). */
export function compassOf(s: RoofSketch, heading: number): string | null {
  if (s.north == null) return null;
  const b = (((heading - s.north) % 360) + 360) % 360;
  return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(b / 45) % 8];
}
