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
  noct?: number; // °C (NOCT / NMOT), default 45
  bifacial?: boolean;
  /** Rear / front efficiency (datasheet "bifaciality", e.g. 0.80). */
  bifaciality?: number;
  source?: string; // "pan" when imported from a PVsyst .PAN file
  warrantyYears?: number;
  note?: string;
  // ---- from a PVsyst .PAN file (all optional; hand-entered modules use typical behaviour)
  depthMm?: number;
  /** Power tolerance (% of Wp): e.g. 0 / +2. */
  tolLowPct?: number;
  tolUpPct?: number;
  /** Cell layout, e.g. "Twin half cells", and cell size (mm). */
  cellLayout?: string;
  cellMm?: [number, number];
  /** Bypass diodes per module. */
  nDiodes?: number;
  frontSurface?: string;
  /** Who tested the module for the PAN file (e.g. a test house). */
  dataSource?: string;
  /** Light-induced degradation (%), when the file states it. */
  lidPct?: number;
  /** Incidence angle modifier: [angle °, factor] points. */
  iam?: [number, number][];
  /** Efficiency at low irradiance relative to STC (%): [W/m², %] e.g. [[200, -1.81], [400, -1.07] …]. */
  lowLight?: [number, number][];
  /** PVsyst one-diode model. */
  diode?: { rs: number; rsh: number; rsh0?: number; rshExp?: number; gamma: number; muGamma?: number; ncs: number; ncp?: number; muIscMa?: number };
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
  nomDcV?: number; // nominal DC (MPP) voltage
  source?: string; // "ond" when imported from a PVsyst .OND file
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

/** Company standard earthing: 4 mm² Cu green cable (LA 10 mm² Cu) or 19 × 3 mm GI strip throughout. */
export type EarthMaterial = "copper" | "gi";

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
  /** AC cable: "al" = aluminium XLPE armoured (company standard), "cu" = copper armoured, "cu-flex" = copper flexible. Missing = copper armoured (older designs). */
  acCable?: "cu" | "al" | "cu-flex";
  /** Chosen sizes (mm²) and AC cores; missing/null = the suggested size. */
  acMm2?: number | null;
  acCores?: string | null;
  dcMm2?: number | null;
  site: { minC: number; maxAmbC: number };
  earthing: { pits: number; laType: "conventional" | "ese"; material?: EarthMaterial };
  mounting?: "elevated" | "flush"; // flush on the roof runs hotter
  /** What is under the panels and how high they sit — for the bifacial rear gain. */
  rear?: import("./bifacial").RearSetup;
  savedAt?: string;
  savedBy?: string;
  /** String-wise shading worked out from the 3D model when saved (refreshed when the model is processed again). */
  stringShade?: import("./stringshade").StringShade | null;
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
  volt: import("./sim").VoltageResult;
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
  voltageLossPct: number; // late start-up / outside the MPPT window
  stringRange: { min: number; rec: number; max: number }; // panels per string
  thermal: import("./sim").ThermalResult;
  inverters: { no: number; kwp: number; ratio: number }[];
  cables: CableSize[];
  /** Sizes the designer can pick, with current rating and voltage drop at this run length. */
  cableOptions: {
    dcAuto: number; acAuto: number;
    dc: { mm2: number; amp: number; dropPct: number; ok: boolean }[];
    ac: { mm2: number; amp: number; dropPct: number; ok: boolean }[];
    acCores: string[]; acCoresAuto: string;
  };
  protection: { dcSpd: string; acSpd: string; acMcb: string; dcIsolator: string; rccb: string; fuses: string | null };
  earthing: { pit: string; purpose: string; connects: string[]; conductor: string }[];
  bom: BomLine[];
  score: CheckLevel;
  /** Shading loss string by string (null when the model has no per-section shade data). */
  stringShade: import("./stringshade").StringShade | null;
  /** Rear-side gain of a bifacial module (and what a bifacial one would give, for monofacial). */
  bifacial: import("./bifacial").BifacialResult;
  /** IAM, low-light and power-tolerance effect of the chosen module over the year. */
  moduleLoss?: import("./module-model").ModuleLosses;
}
