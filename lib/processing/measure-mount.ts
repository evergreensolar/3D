// Measures the mounting of an already processed design again: its layout, the height of every panel, and what follows
// from them (the units, the shade-free area). The same functions as the processing (run.ts), on the stored 3D model and
// panels. Runs in its own process (scripts/shade-area-child.ts), started by mount-heal.ts. No database here.
import { estimateEnergy, MODEL_REV, PROFILE_HOURS, type EnergyEstimate } from "@/lib/energy/model";
import { ucFor } from "@/lib/energy/losschain";
import { withSeries, YearShade } from "@/lib/energy/shadeloss";
import { orientationGroups } from "@/lib/engineering/calc";
import { typicalSeries } from "@/lib/engineering/typical";
import { FLUSH_MAX_M, measureLayout, panelHeights, unsurePanels, type Layout } from "@/lib/scene/layout";
import type { PanelsFile } from "@/lib/scene/panels";
import { computeShadeArea } from "@/lib/scene/shade-area";
import type { ShadeAreaResult } from "@/lib/scene/shade-area-result";
import type { DesignStage } from "@/lib/scene/stage";
import { sunState, SIM_YEAR } from "@/lib/scene/sun";
import { istDate } from "@/lib/time";

export interface MountJob {
  layout: Layout;
  energy: EnergyEstimate | null;
  defaultWp: number | null;
}
export interface MountResult {
  layout: Layout;
  heights: (number | null)[];
  /** Something a reader sees is different: how the panels are mounted, a height by 10 cm or more, or the cooling of a panel. */
  changed: boolean;
  /** The estimate with the new cooling of the panels; null when no panel's cooling changed. */
  energy: EnergyEstimate | null;
  /** False: the stored units could not be worked out again from what is stored, so nothing may be corrected. */
  safe: boolean;
  /** Raised panels would turn flush, but the model does not tell clearly (Layout.mountUnsure): a person decides, nothing is corrected. */
  unsure?: boolean;
  /** The shade-free area measured again (only with `changed`). */
  area?: ShadeAreaResult | null;
}

const far = (a: number | null | undefined, b: number | null | undefined, by = 0.1) => (a == null) !== (b == null) || (a != null && Math.abs(a - b!) >= by - 1e-9);

/** Whether the new measurement tells a reader anything else than the stored one. */
export function mountChanged(was: Layout, old: (number | null)[], now: Layout, heights: (number | null)[]): boolean {
  return (was.mount ?? null) !== (now.mount ?? null) || was.structureType !== now.structureType || far(was.frontClearM, now.frontClearM) || far(was.backClearM, now.backClearM)
    || heights.some((h, i) => ucFor(h) !== ucFor(old[i])) || heights.filter((h, i) => far(h, old[i])).length > heights.length / 20;
}

export async function measureMount(stage: DesignStage, f: PanelsFile, site: { lat: number; lng: number; northOffsetDeg: number }, job: MountJob): Promise<MountResult> {
  const { lat, lng, northOffsetDeg } = site, engine = stage.engine;
  const layout = measureLayout(stage.panels, engine, northOffsetDeg), heights = panelHeights(stage.panels, engine);
  const old = f.panels.map((p) => p.heightM ?? null);
  if (!mountChanged(job.layout, old, layout, heights)) return { layout, heights, changed: false, energy: null, safe: true };
  const doubt = unsurePanels(stage.panels, engine);
  if (doubt.some((x, i) => x && old[i] !== null && old[i]! >= FLUSH_MAX_M)) return { layout, heights, changed: false, energy: null, safe: true, unsure: true };
  const area = await computeShadeArea({ ...site, engine, sliceMs: 1000 });
  if (!heights.some((h, i) => ucFor(h) !== ucFor(old[i]))) return { layout, heights, changed: true, energy: null, safe: true, area };

  const e = job.energy, no = { layout, heights, changed: true, energy: null, safe: false };
  if (!e || e.rev !== MODEL_REV) return no;
  const traced = YearShade.read(f.panels, f.shadeMoments);
  // older versions keep no shade by moments: the light blocked is traced again as their processing did
  const light = traced ? null : new Map<string, number[]>();
  const shadeAt = (month: number, hour: number) => {
    const h = PROFILE_HOURS.indexOf(hour);
    if (traced) return f.panels.map((_, i) => traced.area(i, month - 1, h));
    const key = `${month}/${h}`;
    if (!light!.has(key)) light!.set(key, Array.from(engine.panelShadingDetail(sunState(istDate(SIM_YEAR, month, 21, hour), lat, lng, northOffsetDeg).direction).fractions));
    return light!.get(key)!;
  };
  const kept = e.series?.area, shade = traced ?? YearShade.fromCodes(f.panels, (m) => kept?.[m] ?? 1);
  const estimate = (hs: (number | null)[], series = e.series, facts = e.shade): EnergyEstimate => {
    const base = estimateEnergy({
      lat, lng, northOffsetDeg, shadeAt, panels: f.panels.map((p, i) => ({ normal: p.normal as [number, number, number], weight: p.wp ?? 1, skyShade: p.skyShade ?? 0, uc: ucFor(hs[i]) })),
      ...(traced && series ? { series, shade: facts } : {}),
    });
    return !traced && series ? withSeries(base, series, facts) : base;
  };
  // the stored figures must come out of the stored panels first
  const again = estimate(old);
  if (Math.abs(again.annual.clean - e.annual.clean) > 0.003 * e.annual.clean || Math.abs(again.annual.noShade - e.annual.noShade) > 0.003 * e.annual.noShade) return no;
  // the usual strings follow the panel groups, which a new mounting can join or part
  const groups = (hs: (number | null)[]) => orientationGroups(f.panels.map((p) => p.normal as [number, number, number]), northOffsetDeg, hs).of.join();
  let { series, shade: facts } = e;
  if (series && series.stringing === "typical" && groups(old) !== groups(heights)) {
    if (!shade) return no;
    const t = typicalSeries({ ...site, panels: f.panels.map((p, i) => ({ ...p, heightM: heights[i] })), shade, from: series.from, defaultWp: job.defaultWp, casters: facts?.casters });
    series = { ...t.series, ...(kept ? { area: kept } : {}) }; facts = t.shade;
  }
  return { layout, heights, changed: true, energy: estimate(heights, series, facts), safe: true, area };
}
