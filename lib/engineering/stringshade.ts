// Shading loss string by string. Panels in a string are in series, so they all carry the same current: a
// shaded panel does not just lose its own output — it either holds the current of the whole string down, or
// its bypass diodes switch it out and the string loses that panel's voltage. The inverter's MPPT picks
// whichever of these gives more power. The light a shadow blocks (panel by panel) misses this.
//
// The physics and its assumptions are in lib/energy/shadeloss.ts, the same for the estimate's usual stringing and for
// this design's own strings. `k` goes into the design's yield in place of the estimate's factor (sim.ts designYield), so
// the light lost and the electrical loss of this design each count once.
import { lostPct, panelLevelOf, seriesTotal, seriesYear, YearShade, type DayFactors, type PanelLevel, type ShadePanel } from "@/lib/energy/shadeloss";
import type { StringPlan } from "./stringplan";
import { isFullCell } from "./module-model";
import { mpptsOf } from "./typical";
import type { ModuleSpec } from "./types";

export interface StringShadeRow {
  no: number; inverter: number; mppt: number; panels: number;
  /** Panels that lose more than 1 % of their own sun to shade over the year. */
  shadedPanels: number;
  /** Wiring position of the most shaded panel and its own loss, %. */
  worst: { pos: number; lossPct: number } | null;
  /** Loss if each panel only lost its own shaded share (what the area shading % suggests), %. */
  panelLossPct: number;
  /** Loss of the string as wired in series (with bypass diodes), %. */
  stringLossPct: number;
}

export interface StringShade {
  rows: StringShadeRow[];
  /** All strings together, % of the unshaded output. */
  panelLossPct: number;
  stringLossPct: number;
  /** Extra loss from series wiring, % of the panel-by-panel output. */
  extraPct: number;
  /** Each panel's own loss to shade over the year, % (panels.json order). */
  panelPct: number[];
  /** Factor of the series wiring on the power after near shading, half hour by half hour (missing = saved before it existed). */
  k?: DayFactors;
  /** Panels (panels.json order) of each string of each MPPT, as wired. */
  mppts?: number[][][];
  /** Worked out for a module of full cells (no parallel halves). */
  fullCell?: boolean;
  /** Loss of all strings as wired by month, %. */
  months?: number[];
  /** What would be left with electronics on every panel (micro-inverters / optimisers), %: year and months. */
  panelLevel?: PanelLevel;
}

/** Shade data of the panels: the fine one of newer processing, else the coarser codes. */
export function panelShade(panels: { bypass?: string; shade?: string }[], moments?: number, areaOf?: (month0: number) => number): { shade: YearShade; from: "traced" | "codes" } | null {
  const fine = YearShade.read(panels, moments);
  if (fine) return { shade: fine, from: "traced" };
  const codes = YearShade.fromCodes(panels, areaOf);
  return codes ? { shade: codes, from: "codes" } : null;
}

/**
 * @param plan    string plan of the design (panel → string, in panels.json order)
 * @param panels  panels.json entries (normal, sky view and shade)
 * @param shade   shade already read from the panels (panelShade)
 * @param module  the design's module: full cells lose more to a shadow than half-cut ones
 */
export function stringShading(plan: StringPlan, panels: (ShadePanel & { normal: number[]; bypass?: string; shade?: string })[], ctx: { lat: number; lng: number; northOffsetDeg: number; moments?: number }, shade?: YearShade | null, module?: Pick<ModuleSpec, "cells" | "cellLayout"> | null): StringShade | null {
  const y = shade ?? panelShade(panels, ctx.moments)?.shade;
  if (!y || y.panels !== panels.length) return null;
  const { mppts, of } = mpptsOf(plan);
  const fullCell = !!module && isFullCell(module);
  const r = seriesYear({ ...ctx, panels, shade: y, mppts, fullCell });
  const panelPct = r.panels.map((x) => lostPct(x.area, x.free));
  const at = new Map(of.flatMap((nos, m) => nos.map((no, s) => [no, r.strings[m][s]] as const)));
  const rows: StringShadeRow[] = plan.strings.map((s) => {
    const idx = plan.panels.map((p, i) => (p.string === s.no ? i : -1)).filter((i) => i >= 0).sort((a, b) => plan.panels[a].pos - plan.panels[b].pos);
    const losses = idx.map((i) => ({ pos: plan.panels[i].pos, lossPct: panelPct[i] }));
    const worst = losses.length ? losses.reduce((a, b) => (b.lossPct > a.lossPct ? b : a)) : null;
    const t = at.get(s.no)!;
    return {
      no: s.no, inverter: s.inverter, mppt: s.mppt, panels: idx.length,
      shadedPanels: losses.filter((x) => x.lossPct > 1).length,
      worst: worst && worst.lossPct > 0 ? worst : null,
      panelLossPct: lostPct(t.area, t.free),
      stringLossPct: Math.max(lostPct(t.string, t.free), lostPct(t.area, t.free)),
    };
  });
  const T = seriesTotal(r);
  return {
    rows, panelLossPct: lostPct(T.area, T.free), stringLossPct: lostPct(T.string, T.free), extraPct: lostPct(T.string, T.area), panelPct,
    k: r.k, mppts, ...(fullCell ? { fullCell } : {}), months: r.months.map((m) => lostPct(m.string, m.free)), panelLevel: panelLevelOf(r),
  };
}
