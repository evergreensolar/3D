// The surface of the uploaded model (SketchUp export) a Studio design is drawn on, for the plain design code:
// a water tank, a structure or a block put on the model stands on the model's own roof at that point, not at a
// guessed roof height (which could bury it inside the building). The studio registers a lookup for the model it
// has loaded; it is used only for the design drawn on that same model.
import type { Design, Pt } from "./types";

let probe: { key: string; at: (p: Pt) => number | null } | null = null;

/** The key of an uploaded model as placed in a design (the version, and the parts removed from it). */
export const baseKey = (b: NonNullable<Design["base"]>) => `${b.versionId}|${b.northOffsetDeg}|${[...b.hidden].sort().join(",")}`;

export function setBaseSurface(p: { key: string; at: (p: Pt) => number | null } | null) { probe = p; }

/** Height of the model's top surface at a plan point (its roof, a mumty roof …); null off the model; undefined
 *  when the model isn't loaded (then the roof height set in the studio stands in for it). */
export function baseSurfaceAt(d: Design, p: Pt): number | null | undefined {
  if (!probe || !d.base || probe.key !== baseKey(d.base)) return undefined;
  return probe.at(p);
}
