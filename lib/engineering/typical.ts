// The strings a design will usually get, before anyone has saved its electrical design: the shade loss of the base
// estimate needs some stringing, because panels in series lose more to a shadow than each would alone. It is what the
// electrical design page suggests: a module of the panels' Wp and the best-fitting inverter of the typical catalogue
// (one MPPT per direction where it has them), strings planned by autoStrings. Isomorphic.
import { seriesYear, shadeFacts, panelLevelOf, type SeriesInfo, type SeriesYear, type ShadeCaster, type ShadeFacts, type YearShade } from "@/lib/energy/shadeloss";
import { autoStrings, orientationGroups, rankInverters } from "./calc";
import { defaultInverters, defaultModules } from "./catalog";
import { planFromPanels, type StringPlan } from "./stringplan";

export interface TypicalPanel { center: ArrayLike<number>; tris: ArrayLike<number>; normal: ArrayLike<number>; heightM?: number | null; wp?: number; skyShade?: number }

/** Panels of each string of each MPPT of a string plan, in wiring order. */
export function mpptsOf(plan: StringPlan): { mppts: number[][][]; of: number[][] } {
  const mppts: number[][][] = [], of: number[][] = [], key = new Map<string, number>();
  for (const s of plan.strings) {
    const k = `${s.inverter}/${s.mppt}`;
    if (!key.has(k)) { key.set(k, mppts.length); mppts.push([]); of.push([]); }
    const m = key.get(k)!;
    mppts[m].push(plan.panels.map((p, i) => (p.string === s.no ? i : -1)).filter((i) => i >= 0).sort((a, b) => plan.panels[a].pos - plan.panels[b].pos));
    of[m].push(s.no);
  }
  return { mppts, of };
}

/** A usual stringing for these panels. */
export function typicalStrings(panels: TypicalPanel[], northOffsetDeg: number, defaultWp?: number | null): number[][][] {
  if (!panels.length) return [];
  const rated = panels.map((p) => p.wp).filter((x): x is number => !!x);
  const wp = rated.length ? rated.reduce((a, b) => a + b, 0) / rated.length : defaultWp || 550;
  const module = defaultModules().reduce((a, b) => (Math.abs(b.wp - wp) < Math.abs(a.wp - wp) ? b : a));
  const { groups } = orientationGroups(panels.map((p) => [p.normal[0], p.normal[1], p.normal[2]]), northOffsetDeg, panels.map((p) => p.heightM ?? null));
  const inv = rankInverters(defaultInverters().map((spec) => ({ spec })), (panels.length * module.wp) / 1000, groups.length)[0];
  const mppts = autoStrings(groups, module, inv.spec, inv.count);
  const plan = planFromPanels(panels.map((p) => ({ center: Array.from(p.center), tris: Array.from(p.tris), normal: Array.from(p.normal), heightM: p.heightM ?? null })), { groups, mppts, inverter: inv.spec }, northOffsetDeg);
  return mpptsOf(plan).mppts;
}

/** The electrical effect of the shade on a usual stringing, with the shade's hours and panels, for the estimate. */
export function typicalSeries(o: { lat: number; lng: number; northOffsetDeg: number; panels: TypicalPanel[]; shade: YearShade; from: SeriesInfo["from"]; defaultWp?: number | null; casters?: ShadeCaster[] }): { series: SeriesInfo; shade: ShadeFacts; year: SeriesYear } {
  const mppts = typicalStrings(o.panels, o.northOffsetDeg, o.defaultWp);
  const year = seriesYear({ lat: o.lat, lng: o.lng, northOffsetDeg: o.northOffsetDeg, panels: o.panels, shade: o.shade, mppts });
  const facts = shadeFacts(o);
  return {
    series: { k: year.k, mppts, stringing: "typical", from: o.from }, year,
    shade: { ...facts, panelLevel: panelLevelOf(year), ...(o.casters?.length ? { casters: o.casters } : {}) },
  };
}
