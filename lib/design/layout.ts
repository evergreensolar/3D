// Automatic panel layout: fills the roof outline with rows of panels facing the chosen
// direction, keeping the edge setback and staying clear of rooftop obstructions.
import type { ArraySpec, Block, Design, LibraryBlock, Obstacle, ParamBlock, Pt, TemplateMeta } from "./types";
import { ROUND_KINDS, roofHeight, uid } from "./types";
import { hitsSolid, inFace, interiorPoint, polygonsOverlap, solidOf, type Solid } from "./sketch";
import { baseSurfaceAt } from "./base-surface";
import { fmtLen } from "./units";

const D2R = Math.PI / 180;

export function pointInPolygon(p: Pt, poly: Pt[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function distToSegment(p: Pt, a: Pt, b: Pt) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dz));
}

export function distToEdges(p: Pt, poly: Pt[]) {
  let m = Infinity;
  for (let i = 0; i < poly.length; i++) m = Math.min(m, distToSegment(p, poly[i], poly[(i + 1) % poly.length]));
  return m;
}

export function polygonArea(poly: Pt[]) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % poly.length];
    a += x1 * z2 - x2 * z1;
  }
  return Math.abs(a) / 2;
}

/** Corners of an obstacle footprint (rectangle or circle's bounding square). */
export function obstacleCorners(o: Obstacle, margin = 0): Pt[] {
  const r = o.rot * D2R, c = Math.cos(r), s = Math.sin(r);
  const hw = o.w / 2 + margin, hd = o.d / 2 + margin;
  return ([[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]] as Pt[]).map(([u, v]) => [o.x + u * c - v * s, o.z + u * s + v * c]);
}

export function rectsOverlap(a: Pt[], b: Pt[]) {
  // separating axis test for two convex quads
  for (const poly of [a, b]) {
    for (let i = 0; i < 4; i++) {
      const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % 4];
      const nx = z2 - z1, nz = x1 - x2;
      const pa = a.map(([x, z]) => x * nx + z * nz), pb = b.map(([x, z]) => x * nx + z * nz);
      if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
    }
  }
  return true;
}

export interface PlacedPanel {
  key: string;
  corners: Pt[]; // plan footprint
  center: Pt; // plan centre
  removed: boolean;
  flip?: boolean; // faces the opposite way (odd row of an east–west tent)
}

/** Facing direction (unit, plan) and the row direction for a compass azimuth. */
export function frame(azimuth: number) {
  const b = azimuth * D2R;
  const f: Pt = [Math.sin(b), -Math.cos(b)]; // faces this way (x, z)
  const r: Pt = [-f[1], f[0]]; // along the row
  return { f, r };
}

/** Auto layout (rows filling the roof) for an array spec — used by "Fill roof automatically". */
export function layoutPanels(d: { building: { outline: Pt[] }; obstacles: Obstacle[]; array: ArraySpec }): PlacedPanel[] {
  const poly = d.building.outline;
  if (poly.length < 3) return [];
  const a = d.array;
  const across = a.orientation === "portrait" ? a.panelW : a.panelL; // along the row
  const slope = a.orientation === "portrait" ? a.panelL : a.panelW; // up the tilt
  const depth = slope * Math.cos(a.tilt * D2R); // plan depth of one row
  const pitchRow = depth + a.rowGap, pitchCol = across + a.colGap;
  const { f, r } = frame(a.azimuth);
  // polygon extent in (row, facing) coordinates
  const us = poly.map(([x, z]) => x * r[0] + z * r[1]);
  const vs = poly.map(([x, z]) => x * f[0] + z * f[1]);
  const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  const blockers = d.obstacles.filter((o) => o.onRoof && !o.ignore).map((o) => obstacleCorners(o, o.clearance ?? 0.3));
  const removed = new Set(a.removed);
  const out: PlacedPanel[] = [];
  const toXZ = (u: number, v: number): Pt => [u * r[0] + v * f[0], u * r[1] + v * f[1]];
  // start from the front (sunny) edge so leftovers end up at the back
  for (let row = 0, v = v1 - a.setback - depth; v >= v0 + a.setback - 1e-6; v -= pitchRow, row++) {
    for (let col = 0, u = u0 + a.setback; u + across <= u1 - a.setback + 1e-6; u += pitchCol, col++) {
      const corners: Pt[] = [toXZ(u, v), toXZ(u + across, v), toXZ(u + across, v + depth), toXZ(u, v + depth)];
      if (!corners.every((c) => pointInPolygon(c, poly) && distToEdges(c, poly) >= a.setback - 1e-6)) continue;
      if (blockers.some((b) => rectsOverlap(corners, b))) continue;
      const key = `${row}:${col}`;
      out.push({ key, corners, center: toXZ(u + across / 2, v + depth / 2), removed: removed.has(key) });
    }
  }
  return out;
}

// ---------------------------------------------------------------- structure blocks

const rot2 = (x: number, z: number, deg: number): Pt => {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return [x * c - z * s, x * s + z * c];
};

/** Gap between the two rows of an east–west pair, at the ridge. */
export const EW_RIDGE_GAP = 0.04;

export function paramGeometry(b: ParamBlock) {
  const across = b.orientation === "portrait" ? b.panelW : b.panelL;
  const slope = b.orientation === "portrait" ? b.panelL : b.panelW;
  const depth = slope * Math.cos((b.tilt * Math.PI) / 180);
  const W = b.cols * across + (b.cols - 1) * b.colGap;
  // gap after each row (east–west: tight at the ridge inside a pair, walkway between pairs)
  const gaps = Array.from({ length: Math.max(0, b.rows - 1) }, (_, r) => (b.eastWest && r % 2 === 0 ? EW_RIDGE_GAP : b.rowGap));
  const D = b.rows * depth + gaps.reduce((a, x) => a + x, 0);
  const front = Array.from({ length: b.rows }, (_, r) => D / 2 - r * depth - gaps.slice(0, r).reduce((a, x) => a + x, 0));
  return { across, slope, depth, W, D, front };
}

/** Where the legs of a raised adjustable structure stand (plan), and which are the tall back legs. Same as in 3D. */
export function paramLegs(b: ParamBlock): { p: Pt; high: boolean }[] {
  if (b.height <= 0.25) return [];
  const g = paramGeometry(b);
  const { f, r } = frame(b.facing);
  const half = g.depth / 2 - 0.1;
  const out: { p: Pt; high: boolean }[] = [];
  for (const q of paramPanels(b)) {
    if (q.removed) continue;
    const lo = q.flip ? -half : half; // low edge on the side the panel faces
    for (const s of [-1, 1]) for (const [dv, high] of [[lo, false], [-lo, true]] as const) {
      const a = s * (g.across / 2 - 0.08);
      out.push({ p: [q.center[0] + r[0] * a + f[0] * dv, q.center[1] + r[1] * a + f[1] * dv], high });
    }
  }
  return out;
}
const legSquare = (p: Pt, h = 0.03): Pt[] => [[p[0] - h, p[1] - h], [p[0] + h, p[1] - h], [p[0] + h, p[1] + h], [p[0] - h, p[1] + h]];

/** Panels of an adjustable block in plan (row 0 = front, facing side). */
export function paramPanels(b: ParamBlock): PlacedPanel[] {
  const g = paramGeometry(b);
  const { f, r } = frame(b.facing);
  const removed = new Set(b.removed);
  const at = (u: number, v: number): Pt => [b.x + u * r[0] + v * f[0], b.z + u * r[1] + v * f[1]];
  const out: PlacedPanel[] = [];
  for (let row = 0; row < b.rows; row++) {
    for (let col = 0; col < b.cols; col++) {
      const u0 = -g.W / 2 + col * (g.across + b.colGap), v1 = g.front[row];
      const corners: Pt[] = [at(u0, v1 - g.depth), at(u0 + g.across, v1 - g.depth), at(u0 + g.across, v1), at(u0, v1)];
      const key = `${row}:${col}`;
      out.push({ key, corners, center: at(u0 + g.across / 2, v1 - g.depth / 2), removed: removed.has(key), flip: !!b.eastWest && row % 2 === 1 });
    }
  }
  return out;
}

export function libraryCopies(b: LibraryBlock, t: TemplateMeta) {
  const total = b.repeat * t.w;
  return Array.from({ length: Math.max(1, b.repeat) }, (_, i) => {
    const [dx, dz] = rot2(-total / 2 + t.w / 2 + i * t.w, 0, b.rot);
    return { x: b.x + dx, z: b.z + dz };
  });
}

/** Outline of a block in plan. */
export function blockCorners(b: Block, metas: Record<string, TemplateMeta>): Pt[] {
  if (b.kind === "param") {
    const g = paramGeometry(b);
    const { f, r } = frame(b.facing);
    return ([[-g.W / 2, -g.D / 2], [g.W / 2, -g.D / 2], [g.W / 2, g.D / 2], [-g.W / 2, g.D / 2]] as Pt[])
      .map(([u, v]) => [b.x + u * r[0] + v * f[0], b.z + u * r[1] + v * f[1]] as Pt);
  }
  const t = metas[b.templateId];
  if (!t) return [];
  const hw = (b.repeat * t.w) / 2, hd = t.d / 2;
  return ([[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]] as Pt[]).map(([u, v]) => { const [dx, dz] = rot2(u, v, b.rot); return [b.x + dx, b.z + dz] as Pt; });
}

/** Module rectangles of a library block in plan. */
export function libraryModules(b: LibraryBlock, t: TemplateMeta): Pt[][] {
  return libraryCopies(b, t).flatMap((c) => t.modules.map((m) =>
    ([[m.x - m.w / 2, m.z - m.d / 2], [m.x + m.w / 2, m.z - m.d / 2], [m.x + m.w / 2, m.z + m.d / 2], [m.x - m.w / 2, m.z + m.d / 2]] as Pt[])
      .map(([u, v]) => { const [dx, dz] = rot2(u, v, b.rot); return [c.x + dx, c.z + dz] as Pt; })));
}

/** Whether single modules of a library structure can be taken out (each module maps to its node in the model). */
export const canRemoveModules = (t: TemplateMeta) => t.panelPaths.length === t.modules.length && t.modules.length > 0;

/** Every module of a library block, with its key ("copy:module") and whether it was taken out. */
export function libraryModuleList(b: LibraryBlock, t: TemplateMeta): { key: string; corners: Pt[]; center: Pt; removed: boolean }[] {
  const gone = new Set(canRemoveModules(t) ? b.removed ?? [] : []);
  const per = t.modules.length;
  return libraryModules(b, t).map((corners, i) => {
    const key = `${Math.floor(i / per)}:${i % per}`;
    return { key, corners, center: [corners.reduce((s, p) => s + p[0], 0) / 4, corners.reduce((s, p) => s + p[1], 0) / 4] as Pt, removed: gone.has(key) };
  });
}

export function blockStats(b: Block, metas: Record<string, TemplateMeta>) {
  if (b.kind === "param") {
    const n = b.rows * b.cols - b.removed.filter((k) => { const [r, c] = k.split(":").map(Number); return r < b.rows && c < b.cols; }).length;
    return { panels: n, wp: b.wp, kwp: (n * b.wp) / 1000 };
  }
  const t = metas[b.templateId];
  const n = t ? Math.max(0, t.panelCount * b.repeat - libraryModuleList(b, t).filter((m) => m.removed).length) : 0;
  return { panels: n, wp: t?.wp ?? 0, kwp: t ? (n * t.wp) / 1000 : 0 };
}

export function designStats(d: Design, metas: Record<string, TemplateMeta>) {
  return d.blocks.reduce((acc, b) => { const s = blockStats(b, metas); return { panels: acc.panels + s.panels, kwp: acc.kwp + s.kwp }; }, { panels: 0, kwp: 0 });
}

/** A problem with a block's placement: a short label (shown on the structure) and the alert when a move is refused. */
export interface BlockProblem { text: string; alert: string }

const shrink = (c: Pt[], by: number): Pt[] => {
  const cx = c.reduce((t, p) => t + p[0], 0) / c.length, cz = c.reduce((t, p) => t + p[1], 0) / c.length;
  return c.map(([x, z]) => { const l = Math.hypot(x - cx, z - cz) || 1; const k = Math.max(0, l - by) / l; return [cx + (x - cx) * k, cz + (z - cz) * k] as Pt; });
};

/**
 * Everything wrong with where a block stands. As in real life one thing cannot go into another: a structure may not
 * hang over a roof edge, run into an obstruction (tank, stair room, tree …), a wall or block drawn in the sketch,
 * or another structure on the same level.
 */
export function blockProblems(d: Design, b: Block, metas: Record<string, TemplateMeta>): BlockProblem[] {
  const c = blockCorners(b, metas);
  const out: BlockProblem[] = [];
  if (c.length < 3) return out;
  const edge = standingIssue(d, c);
  if (edge) out.push({ text: edge, alert: `${edge} — not allowed. Keep the whole structure inside the roof, or move it fully onto the ground or onto another roof.` });
  const mid: Pt = [c.reduce((t, p) => t + p[0], 0) / c.length, c.reduce((t, p) => t + p[1], 0) / c.length];
  const level = surfaceKey(d, mid);
  // the height of the surface it stands on (a low wall under part of it doesn't count: it runs into that)
  const own = (d.sketch?.solids ?? []).find((s) => s.id === level);
  const stand = own ? solidTopAt(d, own, mid) : level === "roof" ? roofTopAt(d, mid) : 0;
  const ownLevel = own ? solidBottom(d, own) + own.h : stand; // the eave of a shed building
  const hasRoof = d.building.outline.length >= 3;
  const into = (name: string) => `${name} — a structure can't go into it. Go round it, another way.`;
  // walls and blocks drawn in the sketch that stand up through it (not the one it stands on, nor ones below it)
  for (const s of d.sketch?.solids ?? []) {
    if (s.id === level || s.h <= 0.02 || solidBottom(d, s) + s.h <= ownLevel + 0.01 || !hitsSolid(c, s)) continue;
    const name = s.name && s.name !== "Wall / block" ? s.name : "a wall or block";
    out.push({ text: `Runs into ${name}`, alert: `⛔ Touches ${into(name)}` });
    break;
  }
  // obstructions on its level: on the roof for a structure on a roof, on the ground for one on the ground
  for (const o of d.obstacles) {
    if (o.ignore) continue;
    if (level === "ground" ? o.onRoof && hasRoof && !d.building.ghost : !o.onRoof) continue;
    const oc = obstacleCorners(o, Math.min(0.1, o.clearance ?? 0.1));
    if (!(c.length === 4 ? rectsOverlap(c, oc) : polygonsOverlap(c, oc))) continue;
    const nm = o.name.toLowerCase();
    if (o.kind === "walkway") { out.push({ text: "Blocks a walkway", alert: `⛔ Touches the ${into(nm)}` }); break; }
    // a raised structure may go over it (panels above a water tank) when no leg stands on it and the panels clear its top
    if (b.kind === "param" && b.height > 0.25) {
      const m = Math.min(0.1, o.clearance ?? 0.1);
      const round = ROUND_KINDS.includes(o.kind);
      const onIt = paramLegs(b).some(({ p }) => round ? Math.hypot(p[0] - o.x, p[1] - o.z) < o.w / 2 + m + 0.03 : rectsOverlap(legSquare(p), obstacleCorners(o, m)));
      if (onIt) { out.push({ text: `A leg stands on the ${nm}`, alert: `⛔ A leg would stand on the ${nm}. The structure can go over it, but its legs can't: move it so the legs are clear of the ${nm}.` }); break; }
      const top = (o.onRoof ? standAt(d, [o.x, o.z]) : 0) + o.h;
      const under = stand + b.height; // the lowest edge of the panels
      if (under >= top + 0.1) continue;
      out.push({ text: `Too low to go over the ${nm}`, alert: `⛔ The structure is too low to go over the ${nm}: its panels need to be at least ${fmtLen(top + 0.1 - stand, d.units)} up (now ${fmtLen(b.height, d.units)}). Raise it, or go round the ${nm}.` });
      break;
    }
    out.push({ text: `Runs into the ${nm}`, alert: `⛔ Touches the ${into(nm)}` });
    break;
  }
  // another structure on the same level
  const mine = shrink(c, 0.02);
  for (const q of d.blocks) {
    if (q.id === b.id) continue;
    const qc = blockCorners(q, metas);
    if (qc.length < 3) continue;
    const qm: Pt = [qc.reduce((t, p) => t + p[0], 0) / qc.length, qc.reduce((t, p) => t + p[1], 0) / qc.length];
    if (levelKey(d, qm) !== levelKey(d, mid) || !polygonsOverlap(mine, shrink(qc, 0.02))) continue;
    out.push({ text: "Runs into another structure", alert: `⛔ Touches ${into("another structure")}` });
    break;
  }
  return out;
}

/** Problems with a block's placement (short labels). */
export function blockIssues(d: Design, b: Block, metas: Record<string, TemplateMeta>): string[] {
  return blockProblems(d, b, metas).map((p) => p.text);
}

/** A drawn block tall enough to carry panels on its top (a building drawn as a block, a stair room …). */
const ROOF_BLOCK_H = 0.5;

/** What a point stands on: the highest drawn block over it, the roof, or the ground. */
function surfaceKey(d: Design, p: Pt): string {
  let best = "", top = -Infinity;
  const shed = shedOf(d);
  for (const s of d.sketch?.solids ?? []) {
    // a block tall enough to carry panels, or a part of the roof given its own slope
    if ((s.h <= ROOF_BLOCK_H && !s.roof) || !inFace(p, s)) continue;
    const y = solidTopAt(d, s, p, shed);
    if (y > top) { top = y; best = s.id; }
  }
  if (best) return best;
  const ol = d.building.outline;
  return ol.length >= 3 && pointInPolygon(p, ol) ? "roof" : "ground";
}

/**
 * The level a point stands on, for "does the structure stand on one surface": blocks whose tops are at the same
 * height count as one surface, so a building drawn as two blocks side by side (two rooms) carries one structure
 * across the joint. On a sloped (shed) building the height compared is the eave, the top at the low edge.
 */
export function levelKey(d: Design, p: Pt): string {
  const k = surfaceKey(d, p);
  if (k === "roof" || k === "ground") return k;
  const s = d.sketch!.solids.find((x) => x.id === k)!;
  // a sloped top is its own surface (the two sides of a ridge are two roofs); one shed across rooms is one
  const sl = s.roof ? s.roof : shedOf(d)?.ids.has(s.id) && d.building.roof.type === "mono" ? d.building.roof : null;
  return `top:${Math.round((solidBottom(d, s) + s.h) * 50)}${sl ? `:${sl.slopeDeg}:${sl.downBearing}` : ""}`; // 2 cm
}

/** Points over a footprint (its corners, edges and inside, about every 25 cm) to check what it stands on. */
function footprintSamples(c: Pt[]): Pt[] {
  const out: Pt[] = [...c];
  for (let i = 0; i < c.length; i++) {
    const a = c[i], b = c[(i + 1) % c.length], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.25));
    for (let k = 1; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  const xs = c.map((p) => p[0]), zs = c.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const nx = Math.min(40, Math.max(1, Math.ceil((x1 - x0) / 0.25))), nz = Math.min(40, Math.max(1, Math.ceil((z1 - z0) / 0.25)));
  for (let i = 1; i < nx; i++) for (let j = 1; j < nz; j++) {
    const p: Pt = [x0 + ((x1 - x0) * i) / nx, z0 + ((z1 - z0) * j) / nz];
    if (pointInPolygon(p, c)) out.push(p);
  }
  return out;
}

/**
 * A single-slope (tin shed) roof with no roof outline drawn: the building is the blocks pulled up from the ground,
 * so the slope goes on their tops — one slope across all of them, so two rooms side by side make one shed.
 * Null when the roof is flat, when a roof outline is drawn (the slope goes on that), or when there are no such blocks.
 */
export function shedOf(d: Design): { ids: Set<string>; f: Pt; low: number; tan: number } | null {
  const roof = d.building.roof;
  if (roof.type !== "mono" || d.building.outline.length >= 3) return null;
  // (a block given its own slope keeps it)
  const solids = (d.sketch?.solids ?? []).filter((s) => !s.onRoof && s.base == null && s.h > ROOF_BLOCK_H && !s.holes.length && !s.roof);
  if (!solids.length) return null;
  const { f } = frame(roof.downBearing); // f points down-slope
  const low = Math.max(...solids.flatMap((s) => s.outline.map((q) => q[0] * f[0] + q[1] * f[1])));
  return { ids: new Set(solids.map((s) => s.id)), f, low, tan: Math.tan((roof.slopeDeg * Math.PI) / 180) };
}

/** How a block's top slopes: its own slope, or the shed's (see shedOf); null when flat. `low` is its lowest edge. */
export function solidSlope(d: Design, s: Solid, shed = shedOf(d)): { f: Pt; low: number; tan: number } | null {
  if (s.roof && s.roof.slopeDeg > 0 && !s.holes.length) {
    const { f } = frame(s.roof.downBearing); // f points down-slope
    return { f, low: Math.max(...s.outline.map((q) => q[0] * f[0] + q[1] * f[1])), tan: Math.tan((s.roof.slopeDeg * Math.PI) / 180) };
  }
  return shed && shed.ids.has(s.id) ? shed : null;
}

/** The top of a drawn block at a point: flat, or sloped (its own slope, or part of a shed building — see shedOf). */
export function solidTopAt(d: Design, s: Solid, p: Pt, shed = shedOf(d)): number {
  const top = solidBottom(d, s) + s.h;
  const sl = solidSlope(d, s, shed);
  if (!sl) return top;
  return top + Math.max(0, sl.low - (p[0] * sl.f[0] + p[1] * sl.f[1])) * sl.tan;
}

/**
 * A structure must stand wholly on one surface: inside one roof (the roof outline or the top of one drawn block),
 * or wholly on the ground. Any part hanging over an edge is refused. Returns the problem, or null when it is fine.
 */
export function standingIssue(d: Design, corners: Pt[]): string | null {
  if (corners.length < 3) return null;
  const keys = new Set(footprintSamples(corners).map((p) => levelKey(d, p)));
  if (keys.size > 1) return keys.has("ground") ? "Hangs over the roof edge" : "Hangs over the edge of a roof or block";
  const k = [...keys][0];
  const strictlyIn = (v: Pt) => pointInPolygon(v, corners);
  const ol = d.building.outline;
  if (k === "ground") {
    // all corners on the ground, but a roof could still poke into the middle of a big structure
    // (standing inside the ring of a boundary wall drawn as a block is fine)
    if (ol.length >= 3 && polygonsOverlap(corners, ol)) return "Hangs over the roof edge";
    if ((d.sketch?.solids ?? []).some((s) => s.h > ROOF_BLOCK_H && hitsSolid(corners, s))) return "Hangs over the edge of a roof or block";
    return null;
  }
  // corners all on one roof, but a notch of an L-shaped roof (or a hole) could still cut through it
  // (on blocks the points sampled all over the footprint already found any notch or gap)
  if (k === "roof" && [ol].some((r) => r.some(strictlyIn))) return "Hangs over the roof edge";
  return null;
}

/** Roof surface height at a point (flat or single-slope roof). */
/** Where a drawn block's bottom stands, m above the ground: stacked on another block, on the roof, or on the ground. */
export function solidBottom(d: Design, s: Solid): number {
  if (s.base != null) return s.base;
  if (!s.onRoof) return 0;
  return roofTopAt(d, interiorPoint(s));
}

/**
 * What a face drawn in the plan stands on, as SketchUp does: the top of the highest block under it (draw on a
 * block, pull, draw again on top …), else the roof when it is inside the roof outline, else the ground.
 */
export function faceStand(d: Design, f: { outline: Pt[]; holes: Pt[][] }): { onRoof: boolean; base?: number; y: number } {
  const p = interiorPoint(f);
  const ol = d.building.outline;
  const onRoof = ol.length >= 3 && pointInPolygon(p, ol);
  const floor = onRoof ? roofTopAt(d, p) : 0;
  const own = solidOf(d.sketch?.solids ?? [], f);
  if (own) { const y = solidBottom(d, own); return { onRoof: own.onRoof, base: own.base, y }; }
  const top = blockTopAt(d, p);
  return top > floor + 1e-3 ? { onRoof, base: top, y: top } : { onRoof, y: floor };
}

/** The top of the highest drawn block over this point (−∞ when none). */
export function blockTopAt(d: Design, p: Pt): number {
  let top = -Infinity;
  const shed = shedOf(d);
  for (const s of d.sketch?.solids ?? []) if (s.h > 0.005 && inFace(p, s)) top = Math.max(top, solidTopAt(d, s, p, shed));
  return top;
}

/** Height of the surface at a point seen from above: a drawn block, the roof, or the ground. */
export function surfaceAt(d: Design, p: Pt): number {
  const ol = d.building.outline;
  return Math.max(blockTopAt(d, p), ol.length >= 3 && pointInPolygon(p, ol) ? roofTopAt(d, p) : 0);
}

/** Where a solar structure (or a roof obstacle) stands: the top of a drawn block under it, or the roof.
 *  A block pulled up from the ground and used as the building (no roof outline drawn) carries the panels on its top. */
export function standAt(d: Design, p: Pt): number {
  const ol = d.building.outline;
  const block = blockTopAt(d, p);
  // drawn on an uploaded model: its own roof there (a guessed roof height could bury things inside the building)
  const model = d.base ? baseSurfaceAt(d, p) : undefined;
  if (model != null && (ol.length < 3 || d.building.ghost)) return Math.max(block, model);
  // off the model (it is loaded, nothing drawn there): on the ground
  if (model === null && ol.length < 3) return Number.isFinite(block) ? block : 0;
  const roof = roofTopAt(d, p);
  if (ol.length >= 3 && pointInPolygon(p, ol)) return Math.max(block, roof);
  if (Number.isFinite(block)) return block;
  // outside a drawn roof outline, with no block under it: on the ground (the uploaded-model "ghost" outline excepted).
  // With no roof outline at all there is no roof to stand on — unless the building is an uploaded model.
  if (ol.length >= 3) return d.building.ghost ? roof : 0;
  return d.base ? roof : 0;
}

export function roofTopAt(d: Design, p: Pt): number {
  const top = roofHeight(d);
  const roof = d.building.roof;
  if (roof.type !== "mono" || d.building.outline.length < 3) return top;
  const { f } = frame(roof.downBearing); // f points down-slope
  const proj = (q: Pt) => q[0] * f[0] + q[1] * f[1];
  const low = Math.max(...d.building.outline.map(proj)); // lowest edge = furthest down-slope
  return top + (low - proj(p)) * Math.tan((roof.slopeDeg * Math.PI) / 180);
}

/** A footprint grown outward by m (about its centre). */
function grow(c: Pt[], m: number): Pt[] {
  const cx = c.reduce((t, q) => t + q[0], 0) / c.length, cz = c.reduce((t, q) => t + q[1], 0) / c.length;
  return c.map(([x, z]) => { const dx = x - cx, dz = z - cz, l = Math.hypot(dx, dz) || 1; return [x + (dx / l) * m, z + (dz / l) * m] as Pt; });
}

/** "Fill roof automatically": one adjustable block per row of panels. */
export function autoFillBlocks(d: Design): ParamBlock[] {
  const a = d.array;
  const solids = (d.sketch?.solids ?? []).filter((s) => s.onRoof);
  // stay off walls and blocks drawn on the roof (with the edge setback around them)
  const panels = layoutPanels({ building: d.building, obstacles: d.obstacles, array: { ...a, removed: [] } })
    .filter((p) => !solids.some((s) => hitsSolid(grow(p.corners, a.setback), s)));
  const byRow = new Map<number, { col: number; center: Pt }[]>();
  for (const p of panels) {
    const [row, col] = p.key.split(":").map(Number);
    if (!byRow.has(row)) byRow.set(row, []);
    byRow.get(row)!.push({ col, center: p.center });
  }
  const blocks: ParamBlock[] = [];
  for (const list of byRow.values()) {
    list.sort((x, y) => x.col - y.col);
    // split into runs of consecutive columns
    let run: typeof list = [];
    const flush = () => {
      if (!run.length) return;
      const cx = run.reduce((s, q) => s + q.center[0], 0) / run.length, cz = run.reduce((s, q) => s + q.center[1], 0) / run.length;
      blocks.push({
        id: uid(), kind: "param", x: cx, z: cz, facing: a.azimuth, rows: 1, cols: run.length, orientation: a.orientation, tilt: a.tilt,
        height: a.structureHeight, wp: a.wp, panelL: a.panelL, panelW: a.panelW, rowGap: 0.05, colGap: a.colGap, removed: [],
      });
      run = [];
    };
    for (const q of list) { if (run.length && q.col !== run[run.length - 1].col + 1) flush(); run.push(q); }
    flush();
  }
  return blocks;
}

/** Older (v1) studio designs → v2 with structure blocks. */
export function migrateDesign(raw: unknown): Design {
  const d = raw as Design & { version: number };
  if (d.version === 2) return d;
  const v2: Design = {
    version: 2, site: d.site, units: "m",
    building: { ...d.building, roof: { type: "flat" } }, obstacles: d.obstacles ?? [], blocks: [],
    array: { ...d.array, removed: [] }, inverter: d.inverter ?? null,
  };
  v2.blocks = autoFillBlocks(v2);
  return v2;
}
