// Extra energy from the rear side of bifacial modules. The rear gets light reflected from the roof below,
// so the gain grows with how much the roof reflects (albedo), how high the panels sit above it, and how
// well the cells work from the back (bifaciality, from the datasheet). Flush on the roof or a tin shed:
// the rear sees nothing — no gain.
//
// Gain % = bifaciality × albedo × K(height) × 0.9
//   K(h) = 0.30 × (1 − e^(−h / 0.8 m)): the share of the roof's light reaching the rear, rising with height
//          and levelling off around 2 m (array shading the roof under it, rear view of the roof).
//   0.9   = uneven rear light across the string and the rails / purlins behind the panels.
// This matches published rooftop and field results: about 4–6 % on a plain concrete roof at 1.5–2 m,
// 10–13 % with a white reflective coating, 1–3 % on low structures. Indicative, not a guarantee.
import type { EngineeringDesign, ModuleSpec } from "./types";

export const REAR_SURFACES = [
  { id: "concrete", label: "Concrete / plain roof", albedo: 0.25 },
  { id: "white", label: "White reflective coating", albedo: 0.6 },
  { id: "tin", label: "Tin / metal sheet", albedo: 0.3 },
  { id: "tiles", label: "Clay tiles / brick", albedo: 0.2 },
  { id: "ground", label: "Grass / soil (ground mount)", albedo: 0.2 },
] as const;
export type RearSurface = (typeof REAR_SURFACES)[number]["id"] | "custom";

/** What is under the panels (saved on the design). */
export interface RearSetup { surface: RearSurface; albedo: number; heightM: number | null }

export const DEFAULT_REAR: RearSetup = { surface: "concrete", albedo: 0.25, heightM: null };

/** How one panel group is mounted (saved per group when a site mixes tin-shed and raised-structure panels). */
export interface GroupMount { mounting: "elevated" | "flush"; rear: RearSetup }

/** Below this (m, roof to the middle of the panel) a panel lies on the roof / tin shed; above it sits on a raised structure. */
export const FLUSH_MAX_M = 0.35;

/** The mounting of one panel group: its own setting when the design has per-group mounts, else the design-wide one. */
export function mountOf(d: Pick<EngineeringDesign, "mounting" | "rear" | "mounts">, groupId: string): { flush: boolean; rear: RearSetup } {
  const g = d.mounts?.[groupId];
  if (g) return { flush: g.mounting === "flush", rear: g.rear };
  return { flush: d.mounting === "flush", rear: d.rear ?? DEFAULT_REAR };
}

/** Suggested per-group mounts from what the 3D model measured (tin shed / flush vs raised structure). */
export function detectedMounts(groups: { id: string; mount?: "flush" | "elevated"; heightM?: number | null }[], fallback: Pick<EngineeringDesign, "mounting" | "rear">): Record<string, GroupMount> {
  return Object.fromEntries(groups.map((g) => {
    const flush = g.mount ? g.mount === "flush" : fallback.mounting === "flush";
    const base = fallback.rear ?? DEFAULT_REAR;
    const rear: RearSetup = flush
      ? { surface: "tin", albedo: 0.3, heightM: g.heightM ?? null }
      : { ...base, heightM: g.heightM ?? base.heightM };
    return [g.id, { mounting: flush ? "flush" : "elevated", rear }];
  }));
}

/** "A South 10° (4 panels): flush on tin / metal sheet · B South 15° (4 panels): raised 1.8 m over concrete / plain roof"; null without per-group mounts. */
export function mountingSummary(d: Pick<EngineeringDesign, "mounting" | "rear" | "mounts" | "groups">): string | null {
  if (!d.mounts || !d.groups.some((g) => d.mounts![g.id])) return null;
  return d.groups.filter((g) => g.count > 0).map((g) => {
    const mo = mountOf(d, g.id);
    const surf = (REAR_SURFACES.find((s) => s.id === mo.rear.surface)?.label ?? "custom surface").toLowerCase();
    return `${g.id} ${g.label.split(" · ")[0]} (${g.count} panel${g.count === 1 ? "" : "s"}): ${mo.flush ? `flush on ${surf}` : `raised ${(mo.rear.heightM ?? DEFAULT_HEIGHT_M).toFixed(1)} m over ${surf}`}`;
  }).join(" · ");
}

/** True when the 3D model found panels mounted in more than one way. */
export const mixedMounts = (groups: { mount?: string }[]) => new Set(groups.map((g) => g.mount).filter(Boolean)).size > 1;
/** Panel height used when the 3D model gave none (raised structure). */
export const DEFAULT_HEIGHT_M = 1.0;

/** Rear-side efficiency relative to the front: datasheet value, else typical for the cell type. */
export function bifacialityOf(m: Pick<ModuleSpec, "tech" | "bifacial" | "bifaciality">): number {
  if (m.bifaciality && m.bifaciality > 0) return m.bifaciality;
  const t = m.tech.toLowerCase();
  return t.includes("hjt") || t.includes("hit") ? 0.85 : t.includes("topcon") || t.includes("n-type") ? 0.8 : t.includes("perc") ? 0.7 : 0.75;
}

export const isBifacial = (m: Pick<ModuleSpec, "tech" | "bifacial">) => m.bifacial ?? /bifacial/i.test(m.tech);

const K = (h: number) => 0.3 * (1 - Math.exp(-Math.max(0, h) / 0.8));
export function rearGainPct(phi: number, albedo: number, heightM: number, flush: boolean) {
  if (flush) return 0;
  return Math.round(phi * albedo * K(heightM) * 0.9 * 1000) / 10;
}

export interface BifacialPart { group: string; count: number; flush: boolean; heightM: number; surface: string; albedo: number; gainPct: number }

export interface BifacialResult {
  /** Module is bifacial. */
  bifacial: boolean;
  phi: number;
  albedo: number;
  surface: string;
  heightM: number;
  /** Height came from the 3D model (structure measured) rather than the default. */
  measured: boolean;
  flush: boolean;
  /** Extra energy from the rear, % of the front-side generation (0 when not bifacial or flush). */
  gainPct: number;
  /** What the same design would get: as a bifacial module (for monofacial), with a white roof, at 2 m. */
  ifBifacial: number;
  ifWhite: number;
  if2m: number;
  note: string;
  /** Per panel group, when the design sets mounting per group. */
  parts?: BifacialPart[];
}

/** Rear gain with per-group mounting: each group's own gain, weighted by its panel count. */
export function bifacialResult(d: Pick<EngineeringDesign, "module" | "mounting" | "rear"> & Partial<Pick<EngineeringDesign, "mounts" | "groups">>): BifacialResult {
  const gs = (d.groups ?? []).filter((g) => g.count > 0);
  if (!d.mounts || !gs.length || !gs.some((g) => d.mounts![g.id])) return bifacialOne(d);
  const parts = gs.map((g) => {
    const mo = mountOf(d, g.id);
    const r = bifacialOne({ module: d.module, mounting: mo.flush ? "flush" : "elevated", rear: mo.rear });
    return { g, r };
  });
  const total = parts.reduce((s, x) => s + x.g.count, 0) || 1;
  const w = (f: (r: BifacialResult) => number) => Math.round((parts.reduce((s, x) => s + f(x.r) * x.g.count, 0) / total) * 10) / 10;
  const allFlush = parts.every((x) => x.r.flush), someFlush = parts.some((x) => x.r.flush);
  const raised = parts.filter((x) => !x.r.flush);
  const first = (raised[0] ?? parts[0]).r;
  const flushCount = parts.filter((x) => x.r.flush).reduce((s, x) => s + x.g.count, 0);
  return {
    ...first,
    flush: allFlush,
    // height of the raised part (what the rear gain depends on)
    heightM: raised.length ? Math.round((raised.reduce((s, x) => s + x.r.heightM * x.g.count, 0) / raised.reduce((s, x) => s + x.g.count, 0)) * 10) / 10 : first.heightM,
    gainPct: w((r) => r.gainPct), ifBifacial: w((r) => r.ifBifacial), ifWhite: w((r) => r.ifWhite), if2m: w((r) => r.if2m),
    note: someFlush && !allFlush
      ? `${flushCount} panel${flushCount === 1 ? "" : "s"} lie flush on the roof / shed (no rear light); the rest sit on a raised structure${first.bifacial ? ` and get light reflected from the ${first.surface.toLowerCase()} below` : ""}.`
      : first.note,
    parts: parts.map(({ g, r }) => ({ group: g.id, count: g.count, flush: r.flush, heightM: r.heightM, surface: r.surface, albedo: r.albedo, gainPct: r.gainPct })),
  };
}

function bifacialOne(d: Pick<EngineeringDesign, "module" | "mounting" | "rear">): BifacialResult {
  const m = d.module, rear = d.rear ?? DEFAULT_REAR;
  const bif = isBifacial(m);
  const phi = bif ? bifacialityOf(m) : 0.8;
  const flush = d.mounting === "flush";
  const heightM = rear.heightM ?? DEFAULT_HEIGHT_M;
  const label = REAR_SURFACES.find((s) => s.id === rear.surface)?.label ?? `Custom (albedo ${rear.albedo})`;
  const gain = rearGainPct(phi, rear.albedo, heightM, flush);
  const note = flush
    ? bif ? "Flush on the roof: the rear side sees no light, so a bifacial module gives no extra here — it works like a normal module." : "Flush on the roof: a bifacial module would give no extra here."
    : bif ? `Rear side gets light reflected from the ${label.toLowerCase()} below, ${heightM.toFixed(1)} m under the panels.`
      : "Monofacial module: only the front side makes power.";
  return {
    bifacial: bif, phi, albedo: rear.albedo, surface: label, heightM, measured: rear.heightM != null, flush,
    gainPct: bif ? gain : 0,
    ifBifacial: gain,
    ifWhite: rearGainPct(phi, 0.6, heightM, flush),
    if2m: rearGainPct(phi, rear.albedo, Math.max(2, heightM), false),
    note,
  };
}
