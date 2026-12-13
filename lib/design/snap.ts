// SketchUp-style inference for drawing outlines in plan: snaps the next point to straight / 90° / 45°
// directions (the N–S / E–W axes and the first side of the shape), lines it up with existing corners,
// and closes on the first corner. Returns the guides to draw so the designer sees why it snapped.
import type { Pt } from "./types";

export interface Guide { from: Pt; to: Pt; kind: "ew" | "ns" | "edge" | "align" }
export interface SnapResult { p: Pt; guides: Guide[]; close: boolean; angleTo: number | null }

const D2R = Math.PI / 180;
const norm = (a: number) => ((a % 360) + 360) % 360;
/** Angle of a plan vector in degrees: 0 = east, 90 = south (screen-down). */
const ang = (dx: number, dz: number) => norm(Math.atan2(dz, dx) / D2R);

/**
 * @param pts   corners drawn so far (the last one is where the line starts)
 * @param raw   cursor position (m)
 * @param pxPerM screen scale, for snap distances in pixels
 * @param others corners of other shapes to align with
 */
export function inferPoint(pts: Pt[], raw: Pt, pxPerM: number, on = true, others: Pt[] = []): SnapResult {
  const last = pts[pts.length - 1];
  const out: SnapResult = { p: raw, guides: [], close: false, angleTo: null };
  if (!last) return out;
  const tol = 10 / pxPerM; // 10 px
  if (pts.length >= 3 && Math.hypot(raw[0] - pts[0][0], raw[1] - pts[0][1]) < tol * 1.3) {
    return { p: pts[0], guides: [], close: true, angleTo: null };
  }
  const dx = raw[0] - last[0], dz = raw[1] - last[1], len = Math.hypot(dx, dz);
  const turn = (q: Pt) => {
    if (pts.length < 2 || Math.hypot(q[0] - last[0], q[1] - last[1]) < 1e-6) return null;
    const prev = pts[pts.length - 2];
    return Math.round(Math.abs(((ang(q[0] - last[0], q[1] - last[1]) - ang(last[0] - prev[0], last[1] - prev[1]) + 540) % 360) - 180));
  };
  out.angleTo = turn(raw);
  if (!on || len < 1e-6) return out;

  // direction snap: axes and the first side (each every 45°)
  const dirs: { a: number; kind: Guide["kind"] }[] = [];
  for (let k = 0; k < 8; k++) dirs.push({ a: k * 45, kind: k % 4 === 0 ? "ew" : k % 4 === 2 ? "ns" : "edge" });
  if (pts.length >= 2) {
    const a0 = ang(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
    if (Math.abs(((a0 + 45) % 90) - 45) > 0.5) for (let k = 0; k < 8; k++) dirs.push({ a: norm(a0 + k * 45), kind: "edge" });
  }
  const a = ang(dx, dz);
  let best: { a: number; kind: Guide["kind"] } | null = null, bestDiff = 5; // degrees
  for (const c of dirs) {
    const diff = Math.abs(((a - c.a + 540) % 360) - 180);
    if (diff < bestDiff || (best && diff === bestDiff && c.kind !== "edge")) { bestDiff = diff; best = c; }
  }
  let p: Pt = raw;
  if (best) {
    const ux = Math.cos(best.a * D2R), uz = Math.sin(best.a * D2R);
    const t = dx * ux + dz * uz;
    p = [last[0] + ux * t, last[1] + uz * t];
    out.guides.push({ from: last, to: p, kind: best.a % 180 === 0 ? "ew" : best.a % 180 === 90 ? "ns" : "edge" });
  }

  // line up with another corner (same x or same z)
  // (not the start point itself; the nearest one in line wins)
  const cands = [...pts.slice(0, -1), ...others].filter((q) => Math.abs(q[0] - last[0]) > 1e-6 || Math.abs(q[1] - last[1]) > 1e-6);
  const nearest = (i: 0 | 1, at: Pt) => {
    let v: Pt | null = null;
    for (const q of cands) if (Math.abs(q[i] - at[i]) < tol && (!v || Math.abs(q[i] - at[i]) < Math.abs(v[i] - at[i]) - 1e-9 || (Math.abs(q[i] - v[i]) < 1e-9 && Math.hypot(q[0] - at[0], q[1] - at[1]) < Math.hypot(v[0] - at[0], v[1] - at[1])))) v = q;
    return v;
  };
  const horizontal = best && best.a % 180 === 0, vertical = best && best.a % 180 === 90;
  if (!best || horizontal) {
    const v = nearest(0, p);
    if (v) { p = [v[0], horizontal ? last[1] : p[1]]; out.guides.push({ from: v, to: p, kind: "align" }); }
  }
  if (!best || vertical) {
    const v = nearest(1, p);
    if (v) { p = [vertical ? last[0] : p[0], v[1]]; out.guides.push({ from: v, to: p, kind: "align" }); }
  }
  if (best && !horizontal && !vertical) {
    // along a slanted direction: stop where it meets the x or z of another corner
    const ux = p[0] - last[0], uz = p[1] - last[1], l = Math.hypot(ux, uz) || 1;
    for (const v of cands) {
      if (Math.abs(ux) > 1e-6 && Math.abs(v[0] - p[0]) < tol) {
        const t = (v[0] - last[0]) / (ux / l); p = [v[0], last[1] + (uz / l) * t]; out.guides.push({ from: v, to: p, kind: "align" }); break;
      }
      if (Math.abs(uz) > 1e-6 && Math.abs(v[1] - p[1]) < tol) {
        const t = (v[1] - last[1]) / (uz / l); p = [last[0] + (ux / l) * t, v[1]]; out.guides.push({ from: v, to: p, kind: "align" }); break;
      }
    }
  }
  out.p = [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000];
  out.angleTo = turn(out.p);
  return out;
}

/** Point at an exact length from `from` towards `towards` (typed length while drawing). */
export function atLength(from: Pt, towards: Pt, length: number): Pt {
  const dx = towards[0] - from[0], dz = towards[1] - from[1], l = Math.hypot(dx, dz);
  if (l < 1e-9) return [from[0] + length, from[1]];
  return [Math.round((from[0] + (dx / l) * length) * 1000) / 1000, Math.round((from[1] + (dz / l) * length) * 1000) / 1000];
}
