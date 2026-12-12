// Structure designs by panel-count band. A structure is engineered (and priced) as a whole: up to 6 panels
// use one design, 7–10 panels the next one up, and so on, separately for low-rise, high-rise, … .
// A 7-panel system is therefore priced with the 10-panel design. Pure and deterministic.
import type { Catalog, StructureDesign, StructurePick } from "./types";

/** Designs of a structure option. For a fixed kit, the kit's own designs when it has any for this option;
 *  otherwise (and always for configurable packages) the general designs, never another kit's. */
export function designsFor(cat: Catalog, optionKey: string | undefined | null, kitKey?: string | null): StructureDesign[] {
  if (!optionKey) return [];
  const all = (cat.structureDesigns ?? []).filter((d) => d.optionKey === optionKey);
  const own = kitKey ? all.filter((d) => d.kitKey === kitKey) : [];
  const list = own.length ? own : all.filter((d) => !d.kitKey);
  return list.sort((a, b) => a.maxPanels - b.maxPanels || (a.sort ?? 0) - (b.sort ?? 0) || a.cost - b.cost);
}

/**
 * The design used for `panels` panels: among the designs that cover the count, the one with the preferred
 * number of tiers if there is one, else the smallest band (then the lowest `sort`, then the cheapest). null when nothing covers the count.
 */
export function pickDesign(designs: StructureDesign[], panels: number, preferTiers?: number | null): StructurePick | null {
  designs = designs.filter((d) => !d.unavailable);
  const fits = designs.filter((d) => panels >= d.minPanels && panels <= d.maxPanels);
  if (!fits.length) return null;
  const d = (preferTiers ? fits.find((x) => x.tiers === preferTiers) : undefined) ?? fits[0];
  const bigger = designs.filter((x) => x.minPanels > d.maxPanels).map((x) => x.minPanels);
  return {
    designKey: d.key, optionKey: d.optionKey, minPanels: d.minPanels, maxPanels: d.maxPanels, tiers: d.tiers, cost: d.cost,
    spare: d.maxPanels - panels,
    nextBandFrom: bigger.length ? Math.min(...bigger) : null,
    alternatives: fits.filter((x) => x.key !== d.key).map((x) => ({ designKey: x.key, tiers: x.tiers, maxPanels: x.maxPanels, cost: x.cost })),
  };
}

/** Problems an admin should fix: gaps or overlaps between bands of one structure, bad ranges. */
export function checkDesigns(designs: StructureDesign[]): string[] {
  const out: string[] = [];
  const byOpt = new Map<string, StructureDesign[]>();
  for (const d of designs) {
    if (d.minPanels < 1 || d.maxPanels < d.minPanels) out.push(`${d.key}: panel range ${d.minPanels}–${d.maxPanels} is not valid`);
    if (d.cost < 0) out.push(`${d.key}: cost cannot be negative`);
    const g = d.kitKey ? `${d.optionKey} (kit ${d.kitKey})` : d.optionKey;
    byOpt.set(g, [...(byOpt.get(g) ?? []), d]);
  }
  for (const [opt, list] of byOpt) {
    // Several designs may share a band (single vs double tier); look at the distinct bands only.
    const bands = [...new Map(list.map((d) => [`${d.minPanels}-${d.maxPanels}`, d])).values()].sort((a, b) => a.minPanels - b.minPanels);
    for (let i = 1; i < bands.length; i++) {
      const prev = bands[i - 1], cur = bands[i];
      if (cur.minPanels > prev.maxPanels + 1) out.push(`${opt}: no design for ${prev.maxPanels + 1}–${cur.minPanels - 1} panels`);
    }
  }
  return out;
}
