// One generation figure for every surface (team pages, customer link, PDFs, ERP, savings): the design-adjusted P50.
// With a saved electrical design it is the estimate's PVsyst-style chain run with that design's module, mounting,
// strings, cables and inverter (calc.ts adjustedYield), for the kWp actually connected in strings; without one it is
// the estimate itself for the project's system size. Isomorphic (no DB): the inputs are the saved rows.
import type { DesignVersion, Project } from "@prisma/client";
import { readEstimate, type EnergyEstimate, type EnergyMonth } from "@/lib/energy/model";
import { agingTable, p90Factor, pxx } from "@/lib/energy/losschain";
import type { Layout } from "@/lib/scene/layout";
import type { ShadingSummary } from "@/lib/scene/shading";
import { DEFAULT_REAR } from "./bifacial";
import { adjustedYield, evaluate, type AdjustedYield, type Supply } from "./calc";
import { rulesContext } from "./ratings";
import { estimateAssumptions } from "./sim";
import type { EngineeringDesign, EngineeringResult } from "./types";

type VersionRow = Pick<DesignVersion, "engineering" | "energyEstimate" | "shadingSummary" | "detectedPanelCount"> & { layout?: unknown; lockedAt?: Date | string | null };
/** Version columns the final estimate reads: `lockedAt` too, an approved design keeps the cables it was approved with. */
export const ESTIMATE_COLUMNS = { energyEstimate: true, engineering: true, shadingSummary: true, detectedPanelCount: true, layout: true, lockedAt: true } as const;
type Site = Pick<Project, "latitude" | "longitude" | "northOffsetDeg">;

/** The saved electrical design of a version, evaluated (null when none is saved). */
export function evaluateSaved(p: Site, v: VersionRow, supply?: Supply | null, o: { monthlyUnits?: number | null } = {}): { design: EngineeringDesign; result: EngineeringResult } | null {
  const raw = v.engineering as unknown as EngineeringDesign | null;
  if (!raw?.module || !raw.inverter) return null;
  // designs saved before the bifacial gain: panel height and mounting from the 3D model
  const lay = v.layout as Layout | null | undefined;
  const design: EngineeringDesign = raw.rear ? raw : {
    ...raw,
    rear: { ...DEFAULT_REAR, heightM: lay?.frontClearM != null && lay.backClearM != null ? Math.round(((lay.frontClearM + lay.backClearM) / 2) * 10) / 10 : null },
    mounting: raw.mounting ?? (lay?.mount === "flush" ? "flush" : raw.mounting),
  };
  const result = evaluate(design, {
    lat: p.latitude, lng: p.longitude, northOffsetDeg: p.northOffsetDeg,
    energy: readEstimate(v.energyEstimate), panelsAvailable: v.detectedPanelCount ?? 0,
    shadingPct: (v.shadingSummary as unknown as ShadingSummary | null)?.annualPct ?? null,
    supply,
    ...rulesContext(v),
    ...(o.monthlyUnits != null ? { monthlyUnits: o.monthlyUnits } : {}),
  });
  return { design, result };
}

/** An estimate that already carries a design's figures (never put it through adjustedYield again). */
export type FinalEnergyEstimate = EnergyEstimate & { designApplied?: boolean };

export interface FinalEstimate {
  /** Per kWp: the design's months, profiles, loss chain, P50/P90 and ageing (source "design"), or the estimate as it stands ("base"). */
  estimate: FinalEnergyEstimate | null;
  /** kWp the figures are for: the PV connected in the design's strings, else the project's system size. */
  kwp: number | null;
  source: "design" | "base";
  /** Units a year for `kwp`: P50 (expected, average year) and P90 (poor year, 1 in 10). */
  annualKwh: number | null;
  p90Kwh: number | null;
  /** The stored estimate (converted to the current model) and the evaluated design, for callers that need them. */
  base: EnergyEstimate | null;
  engineering: { design: EngineeringDesign; result: EngineeringResult } | null;
  yield: AdjustedYield | null;
}

/**
 * What the electrical design changes in the live output of the 3D view (module, cables, inverter). The strings' shade is
 * worked out for the moment shown (shadeloss.ts momentFactor), so it is left out here: figures without shade. Older
 * estimates without the string effect: as before, the expected years against each other.
 */
export function liveFactorOf(f: FinalEstimate | null): number {
  if (!f || f.source !== "design" || !f.estimate || !f.base) return 1;
  const k = f.estimate.series ? "noShade" : "clean";
  return f.base.annual[k] > 0 ? f.estimate.annual[k] / f.base.annual[k] : 1;
}

const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Yearly degradation (%) for the ageing table: the project's finance inputs when set, else the estimate's. */
function degradationOf(p: { finance?: unknown }, fallback: number, given?: number) {
  if (typeof given === "number" && Number.isFinite(given)) return given;
  const f = p.finance as { degradationPct?: unknown } | null | undefined;
  return typeof f?.degradationPct === "number" && Number.isFinite(f.degradationPct) ? f.degradationPct : fallback;
}

/**
 * The one estimate to show and to compute savings from. `engineering` may be passed when the caller has already
 * evaluated the saved design (saves evaluating it twice); `degradationPctYr` overrides the finance inputs.
 */
export function finalEstimate(
  p: Site & Pick<Project, "systemSizeKw"> & { finance?: unknown },
  v: VersionRow,
  o: { engineering?: { design: EngineeringDesign; result: EngineeringResult } | null; supply?: Supply | null; degradationPctYr?: number } = {},
): FinalEstimate {
  const base = readEstimate(v.energyEstimate);
  const eng = o.engineering !== undefined ? o.engineering : evaluateSaved(p, v, o.supply);
  const kwp = eng && eng.result.dcKwp > 0 ? eng.result.dcKwp : p.systemSizeKw ?? null;
  const out = (estimate: FinalEnergyEstimate | null, source: FinalEstimate["source"], y: AdjustedYield | null): FinalEstimate => ({
    estimate, kwp, source,
    annualKwh: estimate && kwp ? Math.round(estimate.annual.clean * kwp) : null,
    p90Kwh: estimate && kwp ? Math.round((estimate.annual.p90 ?? estimate.annual.clean * p90Factor(estimate.assumptions?.uncertainty)) * kwp) : null,
    base, engineering: eng, yield: y,
  });
  if (!base) return out(null, eng ? "design" : "base", null);
  const a = estimateAssumptions(base);
  const deg = degradationOf(p, a.degradationPctYr ?? 0.5, o.degradationPctYr);
  const module = eng?.design.module;
  const finish = (e: EnergyEstimate, designApplied: boolean): FinalEnergyEstimate => {
    const p50 = e.annual.clean;
    return {
      ...e,
      // not rounded: the electrical rows and the editor show round(P50 × kWp) from the same unrounded figure
      annual: { ...e.annual, p90: p50 * p90Factor(a.uncertainty) },
      pxx: pxx(p50, a.uncertainty),
      aging: agingTable(p50, { degradationPctYr: deg, degr1Pct: module?.degr1Pct, degrYrPct: module?.degrYrPct }),
      ...(designApplied ? { designApplied: true } : {}),
      ...((eng?.result.rules ?? 4) < 4 ? { shadeAsApproved: true } : {}),
    };
  };
  if ((base as FinalEnergyEstimate).designApplied) return out(base as FinalEnergyEstimate, eng ? "design" : "base", null);
  const y = eng ? adjustedYield(base, eng.result) : null;
  if (!eng || !y) return out(finish(base, false), "base", null);
  const d = y.detail;
  if (!d) {
    // an estimate without a loss chain: scale it by the design's factor
    const k = y.base > 0 ? y.adjusted / y.base : 1;
    const months = base.months.map((m) => ({ ...m, clean: r1(m.clean * k), dirty: r1(m.dirty * k), noShade: r1(m.noShade * k) }));
    const sum = (f: (m: EnergyMonth) => number) => r1(months.reduce((s, m) => s + f(m), 0));
    return out(finish({ ...base, months, profile: (base.profile ?? []).map((r) => r.map((x) => r3(x * k))), annual: { clean: base.annual.clean * k, dirty: sum((m) => m.dirty), noShade: sum((m) => m.noShade) }, performanceRatio: r3(base.performanceRatio * k) }, true), "design", y);
  }
  const months: EnergyMonth[] = base.months.map((m, i) => {
    const dm = d.months[i];
    if (!dm) return m;
    const k = m.clean > 0 ? dm.eGrid / m.clean : 1;
    const days = m.days || dm.days;
    const yr = m.globInc !== undefined ? m.globInc / days : m.yr;
    const ya = dm.eArray / days, yf = dm.eGrid / days;
    return {
      ...m, clean: dm.eGrid, dirty: r1(m.dirty * k),
      // without shade there is no string effect either: only the design's other steps apply
      noShade: r1((m.noShade * k) / (dm.shade > 0 ? dm.shade : 1)), eArray: dm.eArray,
      ya: r2(ya), yf: r2(yf), ...(yr !== undefined ? { lc: r2(yr - ya), ls: r2(ya - yf), pr: yr > 0 ? r3(yf / yr) : 0 } : {}),
    };
  });
  const sum = (f: (m: EnergyMonth) => number) => r1(months.reduce((s, m) => s + f(m), 0));
  // P50 is the chain's own E_Grid (not the sum of rounded months), so every surface shows the same annual figure
  const annual = { clean: d.p50, dirty: sum((m) => m.dirty), noShade: sum((m) => m.noShade) };
  const globInc = months.reduce((s, m) => s + (m.globInc ?? 0), 0);
  const eArray = months.reduce((s, m) => s + (m.eArray ?? 0), 0);
  const yr = globInc / 365, ya = eArray / 365, yf = annual.clean / 365;
  const ss = eng.result.stringShade;
  const est: EnergyEstimate = {
    ...base,
    months, annual,
    profile: d.profile, profileClear: d.profileClear, profileDc: d.profileDc,
    // the stored clear / cloudy DC days are the estimate's, not this design's
    profileClearDc: undefined, profileCloudyDc: undefined,
    performanceRatio: d.pr ?? (globInc > 0 ? r3(annual.clean / globInc) : base.performanceRatio),
    lossChain: d.chain,
    ...(ss?.k ? { series: { k: ss.k, mppts: ss.mppts ?? base.series?.mppts ?? [], stringing: "design" as const, ...(ss.fullCell ? { fullCell: true } : {}), from: base.series?.from ?? "codes" }, ...(base.shade ? { shade: { ...base.shade, ...(ss.panelLevel ? { panelLevel: ss.panelLevel } : {}) } } : {}) } : {}),
    normalized: globInc > 0 ? { yr: r2(yr), ya: r2(ya), yf: r2(yf), lc: r2(yr - ya), ls: r2(ya - yf), pr: r3(yf / yr) } : base.normalized,
    method: `${ss?.k ? base.method.replace("a usual stringing, until the electrical design is saved", "strings as designed") : base.method} With the electrical design: ${eng.design.module.make} ${eng.design.module.wp} Wp modules, ${eng.design.inverterCount > 1 ? `${eng.design.inverterCount} × ` : ""}${eng.design.inverter.make} ${eng.design.inverter.model}, strings, cables and mounting as designed.`,
  };
  return out(finish(est, true), "design", y);
}
