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

// Vikram Solar "HYPERSOL 615-640W" datasheet VSL/ENG/SC/327-V14/STD (HYPERSOL VSMDH.66.615.05 … 640.05). The PAN
// (DEKRA) has the same STC values; it says only "mono" and has no NOCT, fuse, degradation, warranty or load.
const VIKRAM_HYPERSOL: Partial<ModuleSpec> = {
  tech: "N-type bifacial (G12R)", cells: "132 half-cut", tkPmax: -0.29, tkVoc: -0.24, tkIsc: 0.04, noct: 45,
  maxSystemV: 1500, maxSeriesFuseA: 30, bifacial: true, bifaciality: 0.8, lengthMm: 2382, widthMm: 1134, depthMm: 30, weightKg: 32.1,
  tolLowPct: 0, tolUpPct: 3, warrantyYears: 30, productWarrantyYears: 12, degr1Pct: 1, degrYrPct: 0.4, windPa: 2400, snowPa: 5400,
};
const VIKRAM_STC: Record<number, [number, number, number, number]> = { // Voc, Isc, Vmp, Imp
  615: [48.9, 15.89, 41, 15], 620: [49.1, 15.95, 41.2, 15.05], 625: [49.3, 16, 41.4, 15.1], 630: [49.5, 16.05, 41.6, 15.15],
  635: [49.7, 16.11, 41.8, 15.2], 640: [49.9, 16.16, 42, 15.25],
};

function moduleSheet(make: string | undefined, model: string | undefined): Datasheet<"module"> | null {
  const vs = key(model).match(/^(?:HYPERSOL)?VSMDH66(\d{3})05$/);
  if (key(make).startsWith("VIKRAM") && vs && VIKRAM_STC[+vs[1]]) {
    const wp = +vs[1], [voc, isc, vmp, imp] = VIKRAM_STC[wp];
    return { title: "Vikram Solar HYPERSOL 615–640 W datasheet (V14)", values: { ...VIKRAM_HYPERSOL, wp, voc, isc, vmp, imp } };
  }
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

/** How close a file value must be to the datasheet's to count as matching. */
type Tol = { rel?: number; abs?: number };
const STC: Tol = { rel: 0.03 }; // datasheets state ±3 % measuring tolerance
const COEF: Tol = { abs: 0.01 }, EXACT: Tol = { abs: 0 };

/** Fields compared with (or filled from) the datasheet: the ones the design uses. */
const FIELDS: Record<DsKind, [string, string, string, Tol][]> = {
  inverter: [
    ["acKw", "AC power", "kW", EXACT], ["phase", "Phase", "", EXACT], ["maxAcA", "Max AC current", "A", STC], ["nomAcA", "Rated AC current", "A", STC],
    ["maxDcV", "Max DC voltage", "V", EXACT], ["mpptMinV", "MPPT min", "V", EXACT], ["mpptMaxV", "MPPT max", "V", EXACT], ["startV", "Start voltage", "V", EXACT],
    ["mpptCount", "MPPTs", "", EXACT], ["stringsPerMppt", "Strings per MPPT", "", EXACT], ["maxInputA", "Input current per MPPT", "A", STC],
    ["maxIscA", "Isc per MPPT", "A", STC], ["maxDcKw", "Max PV power", "kWp", STC], ["effPct", "Max efficiency", "%", { abs: 0.2 }],
    ["euroEffPct", "European efficiency", "%", { abs: 0.2 }], ["pfMin", "Power factor", "", { abs: 0.01 }],
  ],
  module: [
    ["wp", "Power", "Wp", EXACT], ["voc", "Voc", "V", STC], ["isc", "Isc", "A", STC], ["vmp", "Vmp", "V", STC], ["imp", "Imp", "A", STC],
    ["tkVoc", "Voc coeff.", "%/°C", COEF], ["tkPmax", "Pmax coeff.", "%/°C", COEF], ["tkIsc", "Isc coeff.", "%/°C", COEF],
    ["noct", "NOCT", "°C", { abs: 2 }], ["maxSeriesFuseA", "Series fuse", "A", EXACT], ["maxSystemV", "System voltage", "V", EXACT],
    ["tech", "Cell", "", EXACT], ["bifaciality", "Bifaciality", "", { abs: 0.05 }], ["tolUpPct", "Tolerance +", "%", EXACT],
    ["lengthMm", "Length", "mm", { abs: 2 }], ["widthMm", "Width", "mm", { abs: 2 }], ["depthMm", "Frame depth", "mm", { abs: 1 }], ["weightKg", "Weight", "kg", STC],
    ["degr1Pct", "1st-year degradation", "%", EXACT], ["degrYrPct", "Yearly degradation", "%", EXACT], ["warrantyYears", "Power warranty", "years", EXACT],
    ["productWarrantyYears", "Product warranty", "years", EXACT], ["windPa", "Wind load", "Pa", EXACT], ["snowPa", "Snow load", "Pa", EXACT],
  ],
};

/** Values a PVsyst file never holds, or that the portal only guesses: the datasheet fills these. */
const GAPS: Record<DsKind, string[]> = {
  inverter: ["startV", "maxIscA", "pfMin"],
  module: ["maxSeriesFuseA", "noct", "degr1Pct", "degrYrPct", "warrantyYears", "productWarrantyYears", "windPa", "snowPa"],
};
/** PVsyst says only "mono" for most cells; a datasheet's TOPCon / HJT / PERC is more exact, not a contradiction. */
export const genericTech = (t: unknown) => typeof t === "string" && !/topcon|hjt|heterojunction|perc|ibc|thin film|poly/i.test(t);

/**
 * The fields whose values came from the PVsyst file (they are kept): the list the import stored, or for
 * entries saved before that, every value present except the ones a file never holds.
 */
export function fileKeys(kind: DsKind, spec: object): Set<string> {
  const s = spec as Record<string, unknown>;
  if (Array.isArray(s.fromFile)) return new Set(s.fromFile as string[]);
  const out = new Set(Object.keys(s).filter((k) => s[k] !== undefined && s[k] !== null && s[k] !== ""));
  for (const k of GAPS[kind]) out.delete(k);
  if (kind === "module" && genericTech(s.tech)) out.delete("tech");
  if (kind === "inverter" && (s.pvNote || (typeof s.maxDcKw === "number" && typeof s.acKw === "number" && s.maxDcKw <= s.acKw * 1.05))) out.delete("maxDcKw");
  return out;
}

const fmt = (v: unknown) => (v === undefined || v === null ? "—" : String(v));

/** What the datasheet would fill in (values the file doesn't give), in words; empty when nothing is missing. */
export function datasheetChanges(kind: DsKind, spec: object, ds: Datasheet): string[] {
  const s = spec as Record<string, unknown>, v = ds.values as Record<string, unknown>, keep = fileKeys(kind, spec);
  return FIELDS[kind].filter(([k]) => v[k] !== undefined && !keep.has(k) && v[k] !== s[k]).map(([k, label, unit]) => `${label}: ${fmt(s[k])} → ${fmt(v[k])}${unit ? ` ${unit}` : ""}`);
}

export interface CheckRow { label: string; unit: string; file: string; sheet: string; diff: string; ok: boolean }
/** The file's own values set against the datasheet's: matching within the datasheet's tolerance, or not. */
export function datasheetCheck(kind: DsKind, spec: object, ds: Datasheet): CheckRow[] {
  const s = spec as Record<string, unknown>, v = ds.values as Record<string, unknown>, keep = fileKeys(kind, spec);
  const rows: CheckRow[] = [];
  for (const [k, label, unit, tol] of FIELDS[kind]) {
    const a = s[k], b = v[k];
    if (!keep.has(k) || a === undefined || b === undefined) continue;
    if (typeof a === "number" && typeof b === "number") {
      const d = a - b, ok = tol.rel !== undefined ? Math.abs(d) <= Math.abs(b) * tol.rel + 1e-9 : Math.abs(d) <= (tol.abs ?? 0) + 1e-9;
      const diff = d === 0 ? "same" : tol.rel !== undefined ? `${d > 0 ? "+" : ""}${((d / b) * 100).toFixed(1)} %` : `${d > 0 ? "+" : ""}${+d.toFixed(3)}`;
      rows.push({ label, unit, file: String(a), sheet: String(b), diff, ok });
    } else rows.push({ label, unit, file: fmt(a), sheet: fmt(b), diff: a === b ? "same" : "differs", ok: a === b });
  }
  return rows;
}

/** The file's values, with the gaps filled from the datasheet and a note of what was filled and how the rest compares. */
export function withDatasheet<T extends object>(kind: DsKind, spec: T, ds: Datasheet): T {
  const keep = fileKeys(kind, spec);
  const filled = datasheetChanges(kind, spec, ds);
  const v = ds.values as Record<string, unknown>;
  const next = { ...spec } as Record<string, unknown>;
  for (const [k] of FIELDS[kind]) if (v[k] !== undefined && !keep.has(k)) next[k] = v[k];
  if (kind === "inverter" && !keep.has("maxDcKw") && v.maxDcKw !== undefined) delete next.pvNote;
  delete next.panStc;
  const check = datasheetCheck(kind, next, ds);
  const off = check.filter((r) => !r.ok);
  next.datasheetNote = `Checked against the ${ds.title}: ${check.length - off.length} of ${check.length} file values match${off.length ? ` (differ: ${off.map((r) => `${r.label} ${r.file} vs ${r.sheet}`).join(", ")})` : ""}.${filled.length ? ` Filled from it: ${filled.join(" · ")}.` : ""}`;
  return next as T;
}
