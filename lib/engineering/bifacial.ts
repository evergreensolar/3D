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
}

export function bifacialResult(d: Pick<EngineeringDesign, "module" | "mounting" | "rear">): BifacialResult {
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
