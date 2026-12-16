// String layout plan (top view, north up): every panel coloured by the string it belongs to and numbered
// in wiring order, like the "show stringing" layer of design tools. Panels of each orientation group are
// taken in rows (serpentine), and each string takes its panels from those rows in order, so strings stay
// together on the roof. The installer follows the numbers; the drawing is indicative, not a cable route.
import type { EngineeringDesign } from "./types";
import { orientationGroups } from "./calc";

export const STRING_COLORS = ["#2563eb", "#dc2626", "#16a34a", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#65a30d", "#ea580c", "#4f46e5", "#0d9488", "#b91c1c", "#9333ea", "#ca8a04"];

export interface PlanPanel { outline: [number, number][]; cx: number; cy: number; string: number | null; pos: number; color: string }
export interface PlanString { no: number; inverter: number; mppt: number; count: number; color: string; groups: string[] }
export interface StringPlan {
  /** Plan size in metres; x to the east, y to the south (north is up). */
  w: number; h: number;
  panels: PlanPanel[];
  strings: PlanString[];
  unassigned: number;
}

type PanelIn = { center: number[]; tris: number[] };

function hull(pts: [number, number][]): [number, number][] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: [number, number][] = [], up: [number, number][] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of [...p].reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/**
 * @param panels panels.json entries (model frame: x east, y up, z south before the north offset)
 * @param of     orientation group id of each panel (from orientationGroups)
 */
export function buildStringPlan(panels: PanelIn[], of: string[], d: Pick<EngineeringDesign, "mppts" | "inverter" | "groups">, northOffsetDeg: number): StringPlan {
  // model (x, -z) → true east/north, then to plan (x east, y south)
  const t = (northOffsetDeg * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
  const toPlan = (x: number, z: number): [number, number] => { const n = -z; return [x * cs + n * sn, -(-x * sn + n * cs)]; };

  const raw = panels.map((p) => {
    const pts: [number, number][] = [];
    for (let i = 0; i + 2 < p.tris.length; i += 3) pts.push(toPlan(p.tris[i], p.tris[i + 2]));
    const c = toPlan(p.center[0], p.center[2]);
    return { outline: pts.length >= 3 ? hull(pts) : [c], cx: c[0], cy: c[1] };
  });
  if (!raw.length) return { w: 0, h: 0, panels: [], strings: [], unassigned: 0 };

  // normalise to the top-left corner
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of raw) for (const [x, y] of r.outline) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const out: PlanPanel[] = raw.map((r) => ({
    outline: r.outline.map(([x, y]) => [x - x0, y - y0] as [number, number]), cx: r.cx - x0, cy: r.cy - y0, string: null, pos: 0, color: "#cbd5e1",
  }));

  // wiring order inside each group: rows across the slope, serpentine
  const queue: Record<string, number[]> = {};
  for (const g of d.groups) {
    const idx = out.map((_, i) => i).filter((i) => of[i] === g.id);
    const a = (g.azimuth * Math.PI) / 180;
    // downslope direction in plan (x east, y south) and the row direction across it
    const dv: [number, number] = g.tilt < 3 ? [0, 1] : [Math.sin(a), -Math.cos(a)];
    const du: [number, number] = [dv[1], -dv[0]];
    const pv = (i: number) => out[i].cx * dv[0] + out[i].cy * dv[1];
    const pu = (i: number) => out[i].cx * du[0] + out[i].cy * du[1];
    idx.sort((i, j) => pv(i) - pv(j));
    const rows: number[][] = [];
    for (const i of idx) {
      const row = rows[rows.length - 1];
      if (row && Math.abs(pv(i) - pv(row[0])) < 0.5) row.push(i); else rows.push([i]);
    }
    queue[g.id] = rows.flatMap((row, k) => row.sort((i, j) => (k % 2 ? pu(j) - pu(i) : pu(i) - pu(j))));
  }

  const strings: PlanString[] = [];
  const per = Math.max(1, d.inverter.mpptCount);
  d.mppts.forEach((mp, mi) => {
    for (const s of mp.strings) {
      const segs = s.segments.filter((x) => x.count > 0);
      if (!segs.length) continue;
      const no = strings.length + 1, color = STRING_COLORS[(no - 1) % STRING_COLORS.length];
      let pos = 0;
      for (const seg of segs) {
        const q = queue[seg.group] ?? [];
        for (let k = 0; k < seg.count && q.length; k++) {
          const i = q.shift()!;
          Object.assign(out[i], { string: no, pos: ++pos, color });
        }
      }
      strings.push({ no, inverter: Math.floor(mi / per) + 1, mppt: (mi % per) + 1, count: pos, color, groups: [...new Set(segs.map((x) => x.group))] });
    }
  });
  return { w: x1 - x0, h: y1 - y0, panels: out, strings, unassigned: out.filter((p) => p.string === null).length };
}

/** Same, straight from panels.json entries (groups worked out from the panel normals). */
export function planFromPanels(panels: (PanelIn & { normal: number[]; heightM?: number | null })[], d: Pick<EngineeringDesign, "mppts" | "inverter" | "groups">, northOffsetDeg: number) {
  const { of } = orientationGroups(panels.map((p) => p.normal as [number, number, number]), northOffsetDeg, panels.map((p) => p.heightM ?? null));
  return buildStringPlan(panels, of, d, northOffsetDeg);
}
