// Manufacturer datasheet values that PVsyst files (.OND / .PAN) leave out or state differently. Applied
// when such a file is imported, and offered in the Library for equipment already saved. Only values read
// off a datasheet the team supplied go here. The datasheet is the nameplate (what inspectors check), so its
// values win; a PAN file's own STC figures are kept alongside for reference.
import type { InverterSpec, ModuleSpec } from "./types";

export type DsKind = "module" | "inverter";
type Spec<K extends DsKind> = K extends "module" ? ModuleSpec : InverterSpec;
export interface Datasheet<K extends DsKind = DsKind> { title: string; values: Partial<Spec<K>> }

const key = (s: string | undefined) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

// ---------------------------------------------------------------- inverters

// PVBLINK "2 – 4 KW Mini Single Phase" datasheet (PVBSM2K-M1 … PVBSM4K-M1). The OND for the 3.3K gives
// 3.3 kW as PMaxDC (the datasheet's recommended max PV power is 4.95 kW), and has no Isc, start voltage or
// power factor.
const PVBLINK_MINI: Partial<InverterSpec> = {
  phase: 1, acV: 230, maxDcV: 600, startV: 40, mpptMinV: 80, mpptMaxV: 580, mpptCount: 1, stringsPerMppt: 1,
  maxInputA: 18, maxIscA: 22, pfMin: 0.8, effPct: 98.5, euroEffPct: 98.1, transformer: "Transformerless",
};
const PVBLINK_MODELS: Record<string, Partial<InverterSpec>> = {
  PVBSM2KM1: { acKw: 2, maxAcKw: 2, maxDcKw: 3, nomAcA: 8.7, maxAcA: 8.7 },
  PVBSM3KM1: { acKw: 3, maxAcKw: 3, maxDcKw: 4.5, nomAcA: 13, maxAcA: 13 },
  PVBSM33KM1: { acKw: 3.3, maxAcKw: 3.3, maxDcKw: 4.95, nomAcA: 14.3, maxAcA: 14.3 },
  PVBSM36KM1: { acKw: 3.6, maxAcKw: 3.6, maxDcKw: 5.4, nomAcA: 15.7, maxAcA: 15.7 },
  PVBSM4KM1: { acKw: 4, maxAcKw: 4, maxDcKw: 6, nomAcA: 17.4, maxAcA: 17.4 },
};

function inverterSheet(make: string | undefined, model: string | undefined): Datasheet<"inverter"> | null {
  if (key(make) === "PVBLINK" && PVBLINK_MODELS[key(model)]) return { title: "PVBLINK 2–4 kW Mini Single Phase datasheet", values: { ...PVBLINK_MINI, ...PVBLINK_MODELS[key(model)] } };
  return null;
}

// ---------------------------------------------------------------- modules

// Premier Energies "132 half cut TOPCon cell, bifacial dual glass G12R 600–630 W" datasheet
// (PE-132-600…630 THGB-G12R). Its PAN (URS test house) states Voc 49.50 / Isc 15.62 for the 620 W, the
// datasheet 48.98 / 16.10; the PAN has no NOCT, degradation or mechanical load, and calls it "mono".
const PREMIER_G12R: Partial<ModuleSpec> = {
  tech: "N-type TOPCon bifacial", cells: "132 half-cut (210R)", tkPmax: -0.29, tkVoc: -0.25, tkIsc: 0.045, noct: 45,
  maxSystemV: 1500, maxSeriesFuseA: 30, bifacial: true, bifaciality: 0.8, lengthMm: 2382, widthMm: 1134, depthMm: 35, weightKg: 33.5,
  tolLowPct: 0, tolUpPct: 3, warrantyYears: 30, productWarrantyYears: 12, degr1Pct: 1, degrYrPct: 0.4, windPa: 2400, snowPa: 5400,
};
const PREMIER_STC: Record<number, [number, number, number, number]> = { // Voc, Isc, Vmp, Imp
  600: [48.18, 15.86, 40.44, 14.84], 605: [48.38, 15.92, 40.48, 14.95], 610: [48.58, 15.98, 40.52, 15.06], 615: [48.78, 16.04, 40.56, 15.17],
  620: [48.98, 16.1, 40.6, 15.28], 625: [49.18, 16.16, 40.64, 15.39], 630: [49.38, 16.22, 40.67, 15.5],
};

function moduleSheet(make: string | undefined, model: string | undefined): Datasheet<"module"> | null {
  const pe = key(model).match(/^PE132(\d{3})THGBG12R$/);
  if (key(make).startsWith("PREMIER") && pe && PREMIER_STC[+pe[1]]) {
    const wp = +pe[1], [voc, isc, vmp, imp] = PREMIER_STC[wp];
    return { title: "Premier Energies PE-132 TOPCon G12R 600–630 W datasheet", values: { ...PREMIER_G12R, wp, voc, isc, vmp, imp } };
  }
  return null;
}

// ---------------------------------------------------------------- shared

/** Datasheet values for a module or inverter, or null when none are kept for it. */
export function datasheetFor<K extends DsKind>(kind: K, make: string | undefined, model: string | undefined): Datasheet<K> | null {
  return (kind === "module" ? moduleSheet(make, model) : inverterSheet(make, model)) as Datasheet<K> | null;
}

/** Fields shown when datasheet values replace saved ones: the ones the design uses. */
const LABELS: Record<DsKind, [string, string, string][]> = {
  inverter: [
    ["maxDcKw", "Max PV power", "kWp"], ["maxIscA", "Isc per MPPT", "A"], ["maxInputA", "Input current per MPPT", "A"],
    ["startV", "Start voltage", "V"], ["mpptMinV", "MPPT min", "V"], ["mpptMaxV", "MPPT max", "V"], ["maxDcV", "Max DC voltage", "V"],
    ["mpptCount", "MPPTs", ""], ["stringsPerMppt", "Strings per MPPT", ""], ["phase", "Phase", ""], ["acKw", "AC power", "kW"],
    ["maxAcA", "Max AC current", "A"], ["effPct", "Max efficiency", "%"], ["euroEffPct", "European efficiency", "%"], ["pfMin", "Power factor", ""],
  ],
  module: [
    ["voc", "Voc", "V"], ["isc", "Isc", "A"], ["vmp", "Vmp", "V"], ["imp", "Imp", "A"], ["tkVoc", "Voc coeff.", "%/°C"], ["tkPmax", "Pmax coeff.", "%/°C"],
    ["tkIsc", "Isc coeff.", "%/°C"], ["noct", "NOCT", "°C"], ["maxSeriesFuseA", "Series fuse", "A"], ["maxSystemV", "System voltage", "V"],
    ["tech", "Cell", ""], ["bifaciality", "Bifaciality", ""], ["tolUpPct", "Tolerance +", "%"], ["weightKg", "Weight", "kg"], ["depthMm", "Frame depth", "mm"],
    ["degr1Pct", "1st-year degradation", "%"], ["degrYrPct", "Yearly degradation", "%"], ["warrantyYears", "Power warranty", "years"],
  ],
};

/** What the datasheet would change on a saved item, in words; empty when it already matches. */
export function datasheetChanges(kind: DsKind, spec: object, ds: Datasheet): string[] {
  const out: string[] = [];
  const s = spec as Record<string, unknown>, v = ds.values as Record<string, unknown>;
  for (const [k, label, unit] of LABELS[kind]) {
    const to = v[k], from = s[k];
    if (to === undefined || to === from) continue;
    out.push(`${label}: ${from ?? "—"} → ${to}${unit ? ` ${unit}` : ""}`);
  }
  return out;
}

/** Saved values plus the datasheet's, with a note of what came from it. Notes about guesses the datasheet settles are dropped. */
export function withDatasheet<T extends object>(kind: DsKind, spec: T, ds: Datasheet): T {
  const changes = datasheetChanges(kind, spec, ds);
  const s = spec as Record<string, unknown>;
  const next = { ...spec, ...ds.values } as Record<string, unknown>;
  if (kind === "inverter") delete next.pvNote;
  // keep the PVsyst file's own STC figures when the datasheet's differ (shown next to the measured points)
  if (kind === "module" && s.source === "pan" && !s.panStc && ["voc", "isc", "vmp", "imp"].some((k) => s[k] !== next[k]))
    next.panStc = { voc: s.voc, isc: s.isc, vmp: s.vmp, imp: s.imp };
  next.datasheetNote = `From the ${ds.title}${changes.length ? `: ${changes.join(" · ")}` : " (matches the file)"}.`;
  return next as T;
}
