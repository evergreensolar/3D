// Pre-sale auto layout: click a roof (or the top of a block that is the building), pick the module and how it is
// mounted, and the roof fills with panels — rows far enough apart that one row doesn't shade the next on a winter
// day, panels kept off the shaded parts of the roof (from the shade map), off obstructions and the edge setback.
// The result is ordinary adjustable structures, so everything else (shade check, BOM, quote) works on it as usual.
import type { Design, ParamBlock, Pt } from "./types";
import { uid } from "./types";
import { blockCorners, frame, levelKey, obstacleCorners, rectsOverlap, shedOf, solidTopAt } from "./layout";
import { hitsSolid, inFace, interiorPoint, type Solid } from "./sketch";
import { sunState } from "@/lib/scene/sun";
import { istDate } from "@/lib/time";

const D2R = Math.PI / 180;

export interface AutoOptions {
  wp: number;
  panelL: number; // m, long side
  panelW: number; // m, short side
  /** Portrait, landscape, or whichever fits more panels. */
  orientation: "portrait" | "landscape" | "best";
  /** Flush on a sloped (tin shed) roof: the panels follow the roof (its slope and the way it faces). */
  flush: boolean;
  tilt: number; // degrees (raised structure)
  facing: number; // compass bearing the panels face (raised structure)
  height: number; // clear height under the lower edge (raised structure), m
  setback: number; // kept clear from the roof edge, m
  colGap: number; // between panels in a row, m
  /** Panels on a spot losing more than this share of the year's sun are left out (0.1 = 10 %). */
  shadeLimit: number;
  /** Stop at this many kW (0 = as many as fit); the least shaded spots are kept. */
  targetKw: number;
}

export interface AutoResult {
  blocks: ParamBlock[];
  panels: number;
  kw: number;
  orientation: "portrait" | "landscape";
  /** Gap between rows (plan), m, and the reason for it. */
  rowGap: number;
  /** Spots that fitted but were left out for shade. */
  shaded: number;
  /** The surface filled: "roof" or a block level. */
  level: string;
  tilt: number;
  facing: number;
}

/** Is the roof at this point sloped (a tin shed), and which way / how steep. */
export function slopeAt(d: Design, p: Pt): { slopeDeg: number; downBearing: number } | null {
  const roof = d.building.roof;
  const lvl = levelKey(d, p);
  if (lvl === "roof") return roof.type === "mono" ? { slopeDeg: roof.slopeDeg, downBearing: roof.downBearing } : null;
  if (!lvl.startsWith("top:")) return null;
  // the block whose top is there: its own slope, or the shed's
  const shed = shedOf(d);
  let best: { s: Solid; y: number } | null = null;
  for (const s of d.sketch?.solids ?? []) {
    if ((s.h <= 0.5 && !s.roof) || !inFace(p, s)) continue;
    const y = solidTopAt(d, s, p, shed);
    if (!best || y > best.y) best = { s, y };
  }
  if (!best) return null;
  if (best.s.roof && best.s.roof.slopeDeg > 0) return { ...best.s.roof };
  if (shed?.ids.has(best.s.id) && roof.type === "mono") return { slopeDeg: roof.slopeDeg, downBearing: roof.downBearing };
  return null;
}

/**
 * The gap between rows so that the row in front throws no shade on the row behind from 9 am to 3 pm on 21 December
 * (the lowest sun of the year) — the usual rule for rooftop arrays. Flush panels need none.
 */
export function rowGapFor(lat: number, lng: number, tilt: number, slope: number, facing: number): number {
  if (tilt < 1) return 0.05;
  const H = slope * Math.sin(tilt * D2R); // how far the top edge stands above the bottom edge
  const { f } = frame(facing);
  const y = new Date().getFullYear();
  let gap = 0;
  for (let h = 9; h <= 15; h += 0.5) {
    const s = sunState(istDate(y, 12, 21, h), lat, lng);
    if (!s.up || s.altitudeDeg < 5) continue;
    const [sx, sy, sz] = s.direction;
    const hor = Math.hypot(sx, sz);
    if (hor < 1e-6) continue;
    // the shadow of the top edge falls away from the sun; how far of it reaches back over the row behind
    const len = H * (hor / sy);
    const back = len * ((sx * f[0] + sz * f[1]) / hor);
    gap = Math.max(gap, back);
  }
  return Math.round(Math.max(0.3, gap) * 100) / 100;
}

/** Points to check around a panel: its corners pushed out by the setback (and its middle). */
function ring(c: Pt[], s: number): Pt[] {
  const cx = c.reduce((t, q) => t + q[0], 0) / c.length, cz = c.reduce((t, q) => t + q[1], 0) / c.length;
  const out: Pt[] = [[cx, cz]];
  for (const [x, z] of c) {
    out.push([x, z]);
    if (s > 0) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, 0.7071], [-0.7071, -0.7071]]) out.push([x + dx * s, z + dz * s]);
  }
  for (let i = 0; i < c.length; i++) { const a = c[i], b = c[(i + 1) % c.length]; out.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]); }
  return out;
}

/**
 * Fills the surface under `at` (the roof, or the top of the block clicked) with panels. `lossAt` gives the share of
 * the year's sun lost at a point (from the shade map; NaN = not known); without it no spot is left out for shade.
 */
export function autoLayout(d: Design, at: Pt, o: AutoOptions, lossAt?: (p: Pt) => number): AutoResult | { error: string } {
  const level = levelKey(d, at);
  if (level === "ground") return { error: "Click on the roof (or on the top of the block that is the building)." };
  const slope = slopeAt(d, at);
  const flush = o.flush && !!slope;
  const tilt = flush ? slope!.slopeDeg : o.tilt;
  const facing = flush ? slope!.downBearing : o.facing;
  // things on this roof a panel can't go into: obstructions on the roof, and walls / blocks standing on it
  const onRoof = level === "roof" || level.startsWith("top:");
  const obst = d.obstacles.filter((x) => !x.ignore && (x.onRoof || !d.building.outline.length)).map((x) => obstacleCorners(x, x.clearance ?? 0.3));
  const walls: Solid[] = (d.sketch?.solids ?? []).filter((s) => s.onRoof || s.base != null).filter((s) => s.h > 0.02);
  const sameLevel = (p: Pt) => levelKey(d, p) === level;
  // the surface's extent
  const pts: Pt[] = level === "roof" ? d.building.outline : (d.sketch?.solids ?? []).flatMap((s) => (levelKey(d, interiorPoint(s)) === level ? s.outline : []));
  if (!pts.length || !onRoof) return { error: "Nothing to fill there." };

  const tryOne = (orientation: "portrait" | "landscape", du: number, dv: number) => {
    const across = orientation === "portrait" ? o.panelW : o.panelL;
    const slopeLen = orientation === "portrait" ? o.panelL : o.panelW;
    const depth = slopeLen * Math.cos(tilt * D2R);
    const rowGap = flush ? 0.05 : rowGapFor(d.site.lat, d.site.lng, tilt, slopeLen, facing);
    const pitchRow = depth + rowGap, pitchCol = across + o.colGap;
    const { f, r } = frame(facing);
    const us = pts.map(([x, z]) => x * r[0] + z * r[1]), vs = pts.map(([x, z]) => x * f[0] + z * f[1]);
    const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
    const toXZ = (u: number, v: number): Pt => [u * r[0] + v * f[0], u * r[1] + v * f[1]];
    const spots: { row: number; col: number; center: Pt; loss: number }[] = [];
    let shaded = 0;
    for (let row = 0, v = v1 - o.setback - depth - dv * pitchRow; v >= v0 + o.setback - 1e-6; v -= pitchRow, row++) {
      for (let col = 0, u = u0 + o.setback + du * pitchCol; u + across <= u1 - o.setback + 1e-6; u += pitchCol, col++) {
        const c: Pt[] = [toXZ(u, v), toXZ(u + across, v), toXZ(u + across, v + depth), toXZ(u, v + depth)];
        if (!ring(c, Math.max(0, o.setback - 0.005)).every(sameLevel)) continue; // (a hair inside: a point right on the edge counts as off the roof)
        if (obst.some((b) => rectsOverlap(c, b))) continue;
        // (a block that is itself the surface being filled doesn't count)
        if (walls.some((s) => hitsSolid(c, s) && !(level.startsWith("top:") && levelKey(d, interiorPoint(s)) === level))) continue;
        const center = toXZ(u + across / 2, v + depth / 2);
        let loss = 0;
        if (lossAt) {
          const ls = [center, ...c.map((q) => [(q[0] + center[0]) / 2, (q[1] + center[1]) / 2] as Pt)].map(lossAt).filter((x) => x >= 0);
          loss = ls.length ? ls.reduce((a, x) => a + x, 0) / ls.length : 0;
          if (loss > o.shadeLimit) { shaded++; continue; }
        }
        spots.push({ row, col, center, loss });
      }
    }
    return { orientation, spots, shaded, rowGap, across, depth };
  };

  const orients: ("portrait" | "landscape")[] = o.orientation === "best" ? ["portrait", "landscape"] : [o.orientation];
  let best: ReturnType<typeof tryOne> | null = null;
  for (const or of orients) for (const du of [0, 1 / 3, 2 / 3]) for (const dv of [0, 1 / 3, 2 / 3]) {
    const t = tryOne(or, du, dv);
    if (!best || t.spots.length > best.spots.length || (t.spots.length === best.spots.length && t.shaded < best.shaded)) best = t;
  }
  if (!best || !best.spots.length) return { error: best && best.shaded ? "Every spot that fits is in shade — lower the shade limit check, or move the obstructions." : "No panel fits there with this setback." };

  // a capacity asked for: keep the least shaded spots (front rows first when equal)
  let spots = best.spots;
  if (o.targetKw > 0) {
    const n = Math.max(1, Math.round((o.targetKw * 1000) / o.wp));
    spots = [...spots].sort((a, b) => a.loss - b.loss || a.row - b.row || a.col - b.col).slice(0, n);
  }
  // one structure per run of panels side by side in a row
  const byRow = new Map<number, typeof spots>();
  for (const s of spots) byRow.set(s.row, [...(byRow.get(s.row) ?? []), s]);
  const blocks: ParamBlock[] = [];
  for (const list of [...byRow.values()]) {
    list.sort((a, b) => a.col - b.col);
    let run: typeof list = [];
    const flushRun = () => {
      if (!run.length) return;
      const cx = run.reduce((t, q) => t + q.center[0], 0) / run.length, cz = run.reduce((t, q) => t + q.center[1], 0) / run.length;
      blocks.push({
        id: uid(), kind: "param", x: Math.round(cx * 1000) / 1000, z: Math.round(cz * 1000) / 1000, facing, rows: 1, cols: run.length,
        orientation: best!.orientation, tilt, height: flush ? 0.12 : o.height, wp: o.wp, panelL: o.panelL, panelW: o.panelW,
        rowGap: best!.rowGap, colGap: o.colGap, removed: [],
      });
      run = [];
    };
    for (const s of list) { if (run.length && s.col !== run[run.length - 1].col + 1) flushRun(); run.push(s); }
    flushRun();
  }
  const panels = spots.length;
  return { blocks, panels, kw: Math.round(panels * o.wp) / 1000, orientation: best.orientation, rowGap: best.rowGap, shaded: best.shaded, level, tilt, facing };
}

/** The structures already standing on that surface (replaced by a new auto layout). */
export function blocksOnLevel(d: Design, level: string): string[] {
  return d.blocks.filter((b) => {
    const c = blockCorners(b, {});
    if (!c.length) return false;
    const m: Pt = [c.reduce((t, q) => t + q[0], 0) / c.length, c.reduce((t, q) => t + q[1], 0) / c.length];
    return levelKey(d, m) === level;
  }).map((b) => b.id);
}
