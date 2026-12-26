// One system size for every surface (team pages, customer link, PDF, notifications, ERP).
// With a saved electrical design the design's module rating × the panels of the processed model is the size: the
// panel names of a Design Studio model or a library structure, the project's default Wp and the designer's tags can
// all carry another rating (e.g. 620 Wp names under a 615 Wp module), and the panels are bought and wired as the
// electrical design says. Panels left out of the strings are a separate note ("6 of 7 panels in strings · 3.69 kWp"),
// not a second size. Without a design the size is the processed model's (each panel's tagged / named / default Wp).
// A customer-approved (locked) version keeps the size it was approved with. Isomorphic (no DB).
import type { EngineeringDesign } from "./types";

type ProjectSize = { systemSizeKw: number | null; panelCount?: number | null };
type VersionSize = { engineering: unknown; detectedPanelCount: number | null; lockedAt?: Date | string | null };

export interface SystemSize {
  /** The system size (kWp), the one figure every surface shows. */
  kwp: number | null;
  /** Panels on the roof (processed model). */
  panels: number | null;
  /** The design's module rating (Wp); null without a design. */
  wp: number | null;
  /** "design": module Wp × panels of the saved electrical design; "model": the processed model's (or the approved) size. */
  source: "design" | "model";
  /** Panels in the design's strings and their kWp (null without a design). */
  inStrings: { panels: number; kwp: number } | null;
  /** The version is customer-approved: the stored (approved) size is kept as it is. */
  approved: boolean;
}

/** The saved electrical design of a version (null when none is saved). */
export function savedDesignOf(engineering: unknown): EngineeringDesign | null {
  const d = engineering as EngineeringDesign | null;
  return d?.module && d.inverter && typeof d.module.wp === "number" && d.module.wp > 0 ? d : null;
}

/** Panels wired in the design's strings. */
export function panelsInStrings(d: Pick<EngineeringDesign, "mppts">): number {
  return (d.mppts ?? []).reduce((n, m) => n + (m.strings ?? []).reduce((s, x) => s + (x.segments ?? []).reduce((a, g) => a + (Number(g.count) || 0), 0), 0), 0);
}

/** kWp of `panels` × `wp`, to the watt (as processing stores it). */
export const kwpOf = (panels: number, wp: number) => Math.round(panels * wp) / 1000;

/** Panels of the processed model the design is for. */
function panelsOf(d: EngineeringDesign, v: VersionSize, p: ProjectSize): number {
  if (v.detectedPanelCount != null) return v.detectedPanelCount; // 0: no panels found in the model (no size)
  const groups = (d.groups ?? []).reduce((n, g) => n + (Number(g.count) || 0), 0);
  return groups || p.panelCount || panelsInStrings(d);
}

/** The size a version's saved electrical design gives (null without a design). Ignores the lock: see systemSize. */
export function designSize(p: ProjectSize, v: VersionSize): { kwp: number; panels: number; wp: number; inStrings: { panels: number; kwp: number }; design: EngineeringDesign } | null {
  const d = savedDesignOf(v.engineering);
  if (!d) return null;
  const panels = panelsOf(d, v, p);
  if (!(panels > 0)) return null;
  const used = panelsInStrings(d);
  return { kwp: kwpOf(panels, d.module.wp), panels, wp: d.module.wp, inStrings: { panels: used, kwp: kwpOf(used, d.module.wp) }, design: d };
}

/**
 * The system size of a project as shown with version `v` (the version on the page). A version with a saved electrical
 * design: module Wp × panels, unless it is customer-approved (locked), which keeps the stored size it was approved
 * with. Without one: the stored size (the processed model's).
 */
export function systemSize(p: ProjectSize, v?: VersionSize | null): SystemSize {
  const ds = v ? designSize(p, v) : null;
  const approved = !!v?.lockedAt;
  // a newer version with another number of panels has set the project's size since: the stored one is not this version's
  const notOurs = !!ds && approved && v?.detectedPanelCount != null && p.panelCount != null && p.panelCount !== v.detectedPanelCount;
  if (ds && (!approved || notOurs)) return { kwp: ds.kwp, panels: ds.panels, wp: ds.wp, source: "design", inStrings: ds.inStrings, approved };
  return {
    kwp: p.systemSizeKw ?? null,
    panels: p.panelCount ?? v?.detectedPanelCount ?? null,
    wp: ds?.wp ?? null,
    source: "model",
    inStrings: ds?.inStrings ?? null,
    approved,
  };
}

const kw2 = (x: number) => x.toFixed(2);

/**
 * The note under the size, only when the strings do not hold the whole size: "6 of 7 panels in strings · 3.69 kWp".
 * null when every panel is in the strings (the strings are the size), or without a design.
 */
export function stringsNote(s: SystemSize): string | null {
  const st = s.inStrings;
  if (!st) return null;
  if (s.panels != null && st.panels < s.panels) return `${st.panels} of ${s.panels} panels in strings · ${kw2(st.kwp)} kWp`;
  // a design wired for more panels than the model has (the model changed after the design was saved)
  if (s.panels != null && st.panels > s.panels) return `${st.panels} panels in strings, ${s.panels} in the model · ${kw2(st.kwp)} kWp`;
  // an approved version whose stored size differs from its strings (approved before sizes followed the design)
  if (s.kwp != null && Math.abs(st.kwp - s.kwp) >= 0.005) return `${kw2(st.kwp)} kWp in strings`;
  return null;
}

/** "3.69 kWp" / "Size pending". */
export const sizeLabel = (s: Pick<SystemSize, "kwp">, unit = "kWp") => (s.kwp ? `${s.kwp} ${unit}` : "Size pending");
