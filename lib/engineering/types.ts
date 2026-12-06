// Electrical design types: equipment specs, the saved design (strings per MPPT) and calculation results.

export interface ModuleSpec {
  make: string;
  model: string;
  wp: number;
  tech: string; // "Mono PERC", "TOPCon", "TOPCon bifacial", ...
  cells: string; // "144 half-cut"
  voc: number; // V at STC
  isc: number; // A
  vmp: number;
  imp: number;
  tkVoc: number; // %/°C (negative)
  tkPmax: number; // %/°C (negative)
  tkIsc: number; // %/°C (positive)
  lengthMm: number;
  widthMm: number;
  weightKg: number;
  maxSeriesFuseA: number;
  maxSystemV: number; // 1000 / 1500
  dcr: boolean; // Domestic Content Requirement (needed for PM Surya Ghar subsidy)
  warrantyYears?: number;
  note?: string;
}

export interface InverterSpec {
  make: string;
  model: string;
  phase: 1 | 3;
  acKw: number; // rated AC output
  maxAcA: number; // max AC output current
  maxDcV: number;
  mpptMinV: number;
  mpptMaxV: number;
  startV: number;
  mpptCount: number;
  stringsPerMppt: number;
  maxInputA: number; // per MPPT (usable current)
  maxIscA: number; // per MPPT (short-circuit limit)
  effPct: number; // max / EU efficiency
  maxDcKw?: number; // recommended max PV power
  note?: string;
}

/** Panels that face the same way (one roof face / one side of an east–west structure). */
export interface OrientationGroup {
  id: string; // "A", "B", ...
  label: string; // "South 15°"
  tilt: number;
  azimuth: number; // compass, 180 = south
  count: number;
  normal: [number, number, number]; // model frame
}

export interface StringSeg { group: string; count: number }
export interface PvString { segments: StringSeg[] }
export interface MpptInput { strings: PvString[] }

/** Saved on DesignVersion.engineering. */
export interface EngineeringDesign {
  version: 1;
  moduleId: string | null;
  module: ModuleSpec;
  inverterId: string | null;
  inverter: InverterSpec;
  inverterCount: number; // identical inverters (each wired the same)
  mppts: MpptInput[]; // all MPPTs of all inverters; inverter k owns [k·mpptCount, (k+1)·mpptCount)
  groups: OrientationGroup[];
  dcRunM: number; // one-way string cable run, array → inverter
  acRunM: number; // inverter → ACDB → meter
  site: { minC: number; maxAmbC: number };
  earthing: { pits: number; laType: "conventional" | "ese" };
  savedAt?: string;
  savedBy?: string;
}

export type CheckLevel = "ok" | "warn" | "fail";
export interface Check { level: CheckLevel; title: string; detail: string }

export interface MpptResult {
  index: number;
  strings: number;
  seriesMax: number;
  vocCold: number;
  vmpHot: number;
  vmpCold: number;
  impTotal: number;
  iscTotal: number;
  kwp: number;
  groups: string[];
  mismatchPct: number;
  fuseA: number | null; // per-string fuse (only when ≥3 strings in parallel)
  isolatorA: number;
}

export interface CableSize { label: string; mm2: number; designA: number; dropPct: number; lengthM: number; spec: string }

export interface BomLine { item: string; spec: string; qty: number; unit: string }

export interface EngineeringResult {
  panelsUsed: number;
  panelsAvailable: number;
  dcKwp: number;
  acKw: number;
  dcAcRatio: number;
  mppts: MpptResult[];
  checks: Check[];
  losses: { label: string; pct: number; note: string }[];
  mismatchPct: number;
  clippingPct: number;
  cables: CableSize[];
  protection: { dcSpd: string; acSpd: string; acMcb: string; dcIsolator: string; rccb: string; fuses: string | null };
  earthing: { pit: string; purpose: string; connects: string[]; conductor: string }[];
  bom: BomLine[];
  score: CheckLevel;
}
