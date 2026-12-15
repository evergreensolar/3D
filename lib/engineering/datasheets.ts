// Manufacturer datasheet values that PVsyst .OND files leave out or get wrong. Applied when such a file is
// imported, and offered in the Library for inverters already saved. Only values read off a datasheet the
// team supplied go here.
import type { InverterSpec } from "./types";

export interface Datasheet { title: string; values: Partial<InverterSpec> }

// PVBLINK "2 – 4 KW Mini Single Phase" datasheet (PVBSM2K-M1 … PVBSM4K-M1). The OND for the 3.3K gives
// 3.3 kW as PMaxDC (the datasheet's recommended max PV power is 4.95 kW), and has no Isc, start voltage or
// power factor.
const PVBLINK_MINI = { title: "PVBLINK 2–4 kW Mini Single Phase datasheet", common: {
  phase: 1, acV: 230, maxDcV: 600, startV: 40, mpptMinV: 80, mpptMaxV: 580, mpptCount: 1, stringsPerMppt: 1,
  maxInputA: 18, maxIscA: 22, pfMin: 0.8, effPct: 98.5, euroEffPct: 98.1, transformer: "Transformerless",
} satisfies Partial<InverterSpec> };
const PVBLINK_MODELS: Record<string, Partial<InverterSpec>> = {
  PVBSM2KM1: { acKw: 2, maxAcKw: 2, maxDcKw: 3, nomAcA: 8.7, maxAcA: 8.7 },
  PVBSM3KM1: { acKw: 3, maxAcKw: 3, maxDcKw: 4.5, nomAcA: 13, maxAcA: 13 },
  PVBSM33KM1: { acKw: 3.3, maxAcKw: 3.3, maxDcKw: 4.95, nomAcA: 14.3, maxAcA: 14.3 },
  PVBSM36KM1: { acKw: 3.6, maxAcKw: 3.6, maxDcKw: 5.4, nomAcA: 15.7, maxAcA: 15.7 },
  PVBSM4KM1: { acKw: 4, maxAcKw: 4, maxDcKw: 6, nomAcA: 17.4, maxAcA: 17.4 },
};

const key = (s: string | undefined) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Datasheet values for an inverter, or null when none are kept for it. */
export function datasheetFor(make: string | undefined, model: string | undefined): Datasheet | null {
  if (key(make) === "PVBLINK" && PVBLINK_MODELS[key(model)]) return { title: PVBLINK_MINI.title, values: { ...PVBLINK_MINI.common, ...PVBLINK_MODELS[key(model)] } };
  return null;
}

/** Fields shown when datasheet values replace saved ones (the ones the design uses). */
export const DATASHEET_LABELS: [keyof InverterSpec, string, string][] = [
  ["maxDcKw", "Max PV power", "kWp"], ["maxIscA", "Isc per MPPT", "A"], ["maxInputA", "Input current per MPPT", "A"],
  ["startV", "Start voltage", "V"], ["mpptMinV", "MPPT min", "V"], ["mpptMaxV", "MPPT max", "V"], ["maxDcV", "Max DC voltage", "V"],
  ["mpptCount", "MPPTs", ""], ["stringsPerMppt", "Strings per MPPT", ""], ["phase", "Phase", ""], ["acKw", "AC power", "kW"],
  ["maxAcA", "Max AC current", "A"], ["effPct", "Max efficiency", "%"], ["euroEffPct", "European efficiency", "%"], ["pfMin", "Power factor", ""],
];

/** What the datasheet would change on a saved inverter, in words; empty when it already matches. */
export function datasheetChanges(spec: Partial<InverterSpec>, ds: Datasheet): string[] {
  const out: string[] = [];
  for (const [k, label, unit] of DATASHEET_LABELS) {
    const to = ds.values[k], from = spec[k];
    if (to === undefined || to === from) continue;
    out.push(`${label}: ${from ?? "—"} → ${to}${unit ? ` ${unit}` : ""}`);
  }
  return out;
}

/** Saved values plus the datasheet's, with a note of what came from it. Notes about guesses the datasheet settles are dropped. */
export function withDatasheet<T extends Partial<InverterSpec>>(spec: T, ds: Datasheet): T {
  const changes = datasheetChanges(spec, ds);
  const next = { ...spec, ...ds.values } as T;
  delete next.pvNote;
  next.datasheetNote = `From the ${ds.title}${changes.length ? `: ${changes.join(" · ")}` : " (matches the file)"}.`;
  return next;
}
