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
  /** Operating points measured by the test house (PAN "OperPoints"): irradiance W/m², cell °C, Voc, Isc, Vmp, Imp, Pmp. */
  measured?: { g: number; t: number; voc: number; isc: number; vmp: number; imp: number; pmp: number }[];
  /** Max reverse current of a bypass diode (A). */
  diodeMaxA?: number;
  // ---- from the manufacturer's datasheet (lib/engineering/datasheets.ts)
  /** Degradation: first year and each year after (%). */
  degr1Pct?: number;
  degrYrPct?: number;
  productWarrantyYears?: number;
  /** Certified mechanical load (Pa): wind (rear), snow (front). */
  windPa?: number;
  snowPa?: number;
  /** Fields whose values came from the PVsyst file (kept over datasheet values). */
  fromFile?: string[];
  /** Which values came from the datasheet. */
  datasheetNote?: string;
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
  // ---- more from a PVsyst .OND file (all optional)
  /** Nominal AC voltage: 230 V phase–neutral (single phase) or 400 / 415 V line–line (three phase). */
  acV?: number;
  /** AC current at rated power (A). */
  nomAcA?: number;
  /** Max AC output (kW), above the rated power when it is cool. */
  maxAcKw?: number;
  /** European weighted efficiency (%). */
  euroEffPct?: number;
  /** Efficiency curve: [% of rated AC output, efficiency %]. */
  effCurve?: [number, number][];
  /** DC power the inverter needs before it feeds anything (W). */
  thresholdW?: number;
  /** Output by temperature: max power up to fullC, rated up to nomC, limKw at limC, off above offC (°C). */
  derate?: { fullC?: number; nomC?: number; limC?: number; limKw?: number; offC?: number };
  /** Lowest power factor it can run at (e.g. 0.8 lead / lag). */
  pfMin?: number;
  /** Night-time consumption (W). */
  nightLossW?: number;
  widthMm?: number;
  heightMm?: number;
  depthMm?: number;
  weightKg?: number;
  /** "Transformerless" or "With transformer". */
  transformer?: string;
  /** String inputs in total. */
  nInputs?: number;
  /** Max DC current as written in the file (PVsyst: all inputs together). */
  dcTotalA?: number;
  /** Rated DC power (kW). */
  nomDcKw?: number;
  dataSource?: string;
  /** Set when the file's phase was corrected from its AC current. */
  phaseNote?: string;
  /** The file's DC current (dcTotalA) is a per-MPPT short-circuit limit, not a total for all inputs. */
  dcPerMppt?: boolean;
  /** How the per-MPPT current was read from the file. */
  dcNote?: string;
  /** Why the max PV power is not the file's PMaxDC (when that is only the DC input rating). */
  pvNote?: string;
  /** How the file compares with the manufacturer's datasheet, and what was filled from it (lib/engineering/datasheets.ts). */
  datasheetNote?: string;
  /** Fields whose values came from the PVsyst file (kept over datasheet values). */
  fromFile?: string[];
  // ---- hybrid / battery side (all optional: a missing topology means a grid-tie inverter)
  /** "grid-tie" (no battery), "hybrid" (battery + backup + grid) or "off-grid-pcu" (Indian solar PCU / off-grid inverter). */
  topology?: InverterTopology;
  /** DC = PV and battery share one inverter (usual for hybrids); AC = a separate battery inverter. */
  coupling?: "DC" | "AC";
  /** Battery input, from the datasheet (PVsyst has no battery block in .OND files). */
  battery?: InverterBatteryPort;
  /** Backup (EPS / UPS) output used in a power cut. */
  backup?: InverterBackup;
  /** It can hold export to a set limit (zero-export / CT meter). */
  exportLimit?: boolean;
  /** Units that can run in parallel. */
  parallelMax?: number;
}

/** Electrical system the customer wants (survey `system.type`); the designer confirms it in the design. */
export type SystemType = "ON_GRID" | "HYBRID" | "OFF_GRID";
export const SYSTEM_TYPE_LABEL: Record<SystemType, string> = { ON_GRID: "On-grid", HYBRID: "Hybrid (solar + battery + grid)", OFF_GRID: "Off-grid" };

export type InverterTopology = "grid-tie" | "hybrid" | "off-grid-pcu";
/** The inverter can take a battery (hybrid or PCU). */
export const takesBattery = (inv: Pick<InverterSpec, "topology">) => inv.topology === "hybrid" || inv.topology === "off-grid-pcu";

export type BatteryChem = "LFP" | "LEAD_ACID_TUBULAR" | "LEAD_ACID_VRLA";
export const BATTERY_CHEM_LABEL: Record<BatteryChem, string> = { LFP: "Lithium (LFP)", LEAD_ACID_TUBULAR: "Tubular lead-acid", LEAD_ACID_VRLA: "Sealed lead-acid (VRLA)" };
export const isLeadAcid = (c: BatteryChem) => c !== "LFP";
export type BmsComm = "CAN" | "RS485" | "NONE";

/** Battery side of a hybrid inverter / PCU. */
export interface InverterBatteryPort {
  /** LV = 48 V class (about 40–60 V); HV = a series stack (100 V and above). */
  bus: "LV" | "HV";
  /** Battery types it can charge correctly. */
  chems: BatteryChem[];
  /** Battery voltage window (V). */
  vMin: number;
  vMax: number;
  vNom?: number;
  maxChargeA: number;
  maxDischargeA: number;
  maxChargeKw: number;
  maxDischargeKw: number;
  /** PV → battery efficiency (%); default 97 DC-coupled, 95 AC-coupled. */
  chargeEffPct?: number;
  /** Battery → AC efficiency (%); default 95. */
  dischargeEffPct?: number;
  /** BMS protocols it talks. */
  bmsComm: BmsComm[];
  /** It can charge the battery from the grid. */
  gridCharge: boolean;
}

/** Backup output of a hybrid inverter / PCU. */
export interface InverterBackup {
  /** Continuous backup power (kW). */
  kw: number;
  /** Surge (kVA) for peakS seconds — fridge, pump or motor starts. */
  peakKva?: number;
  peakS?: number;
  /** Change-over time in a power cut (ms). */
  switchMs: number;
  /** EPS / UPS socket or DB, the whole house, or no backup output. */
  port: "EPS" | "UPS" | "full-home" | "none";
}

/** One battery module or block (Library → Batteries). Pack = series × parallel of these. */
export interface BatterySpec {
  make: string;
  model: string;
  chem: BatteryChem;
  /** LV = 48 V class; HV = modules for a high-voltage series stack. */
  bus: "LV" | "HV";
  /** Module nominal V (51.2 for 16-cell LFP, 12 for a lead-acid block). */
  nomV: number;
  /** Module V when empty / full (LFP 16s 44.8 / 57.6; 12 V lead-acid 10.5 / 14.4). */
  vMin: number;
  vMax: number;
  /** Rated Ah (lead-acid: C10). */
  ah: number;
  /** Nominal energy (kWh) = nomV × Ah / 1000. */
  kwh: number;
  /** Maker's recommended depth of discharge (%): LFP 90, tubular 50. */
  dodPct: number;
  /** Continuous charge / discharge current per module (A). */
  maxChargeA: number;
  maxDischargeA: number;
  peakDischargeA?: number;
  /** DC-to-DC round trip of the battery alone (%): LFP 95, lead-acid 80. */
  rtePct: number;
  /** Rated cycles at a depth of discharge (e.g. 6000 at 80 %). */
  cycles: number;
  cyclesAtDodPct: number;
  /** Calendar life (years) at a reference temperature (°C); every +10 °C halves it. */
  calendarYears: number;
  calendarRefC: number;
  /** Warranty (years) and the capacity left at its end (%). */
  warrantyYears: number;
  eolPct: number;
  selfDischargePctMonth: number;
  /** Has its own battery management system, and the protocols it talks. */
  bms: boolean;
  bmsComm: BmsComm[];
  /** Modules allowed in series / in parallel. */
  seriesMax: number;
  parallelMax: number;
  /** Operating temperature (°C). */
  tempMinC: number;
  tempMaxC: number;
  weightKg?: number;
  widthMm?: number;
  heightMm?: number;
  depthMm?: number;
  ip?: string;
  /** Needs a ventilated room (flooded lead-acid gives off hydrogen when charging). */
  ventilation?: boolean;
  /** "generic" = typical values added by the portal; "datasheet" = entered from the maker's datasheet. */
  source?: "generic" | "datasheet";
  note?: string;
  datasheetNote?: string;
}

/** Backup needs and power cuts as the site survey records them (`payload.backup`); every value may be unknown. */
export type CutTime = "MORNING" | "DAY" | "EVENING" | "NIGHT";
export interface CriticalLoad { what: string; watts: number; qty: number; hours: number }
export interface SiteBackup {
  cutsPerDay: number | null;
  cutHoursPerDay: number | null;
  cutTimes: CutTime[];
  backupHoursWanted: number | null;
  criticalLoadW: number | null;
  criticalLoads: CriticalLoad[];
  existingInverterBattery: boolean | null;
  existingDg: boolean | null;
  batteryLocation: string | null;
  batteryToInverterM: number | null;
}

export type BatteryStrategy = "SELF_USE" | "BACKUP" | "TOU";

/** The battery bank of a design. */
export interface DesignBattery {
  /** Library id (null when typed in by hand). */
  id: string | null;
  spec: BatterySpec;
  /** Modules in series × strings in parallel. */
  series: number;
  parallel: number;
  /** BACKUP keeps a reserve for power cuts (default); SELF_USE cycles it daily; TOU discharges in the evening window only. */
  strategy: BatteryStrategy;
  /** Highest charge (%): default 95 LFP, 100 lead-acid. */
  socMaxPct?: number;
  /** Lowest charge in a power cut (%): default 10 LFP, 30 lead-acid. */
  socMinPct?: number;
  /** Reserve kept for power cuts (%); null = worked out from the backup need. */
  reservePct?: number | null;
  /** Top the battery up from the grid to the reserve (default true for BACKUP). */
  gridChargeToReserve?: boolean;
  /** TOU discharge window (hours, 0–24); default 18–23. */
  touWindow?: [number, number];
  /** Battery → inverter cable run (m), one way; default 2. */
  runM: number;
  /** Chosen battery cable size (mm²); missing/null = the suggested size. */
  mm2?: number | null;
  /** Room temperature where the battery sits (°C); default 30. */
  tempC?: number;
}

/** What the battery must keep running in a power cut. */
export interface DesignBackup {
  /** Critical load (kW) and how long it must run (h). */
  criticalKw: number;
  hours: number;
  criticalLoads?: CriticalLoad[];
  /** Inverter → backup DB cable run (m); default 5. */
  epsRunM?: number;
  cutsPerDay?: number;
  cutHoursPerDay?: number;
  cutTimes?: CutTime[];
}

/** The site's electricity use, for self-consumption and the battery simulation. */
export interface DesignLoad {
  monthlyUnits: number | null;
  shape: "RESIDENTIAL" | "COMMERCIAL";
  /** More in summer (fans, AC), less in winter. */
  seasonal: boolean;
}

/** Panels that face the same way (one roof face / one side of an east–west structure). */
export interface OrientationGroup {
  id: string; // "A", "B", ...
  label: string; // "South 15°"
  tilt: number;
  azimuth: number; // compass, 180 = south
  count: number;
  normal: [number, number, number]; // model frame
  /** How these panels sit, measured from the 3D model: flush on the roof / tin shed, or on a raised structure. */
  mount?: "flush" | "elevated";
  /** Middle of the panels above the roof / shed under them, m (median of the group). */
  heightM?: number | null;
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
  /** Rating rules the design was saved or approved with (ratings.ts RATING_RULES); set by the server. */
  ratingRules?: number;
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
  /**
   * Mounting set per panel group (e.g. A on a tin shed, B on a raised structure). When present it replaces
   * `mounting` / `rear` for the groups it lists.
   */
  mounts?: Record<string, import("./bifacial").GroupMount>;
  savedAt?: string;
  savedBy?: string;
  /** String-wise shading worked out from the 3D model when saved (refreshed when the model is processed again). */
  stringShade?: import("./stringshade").StringShade | null;
  // ---- hybrid / battery (all optional: a design without them is an on-grid design, exactly as before)
  /** Missing = "ON_GRID". */
  systemType?: SystemType;
  battery?: DesignBattery;
  backup?: DesignBackup;
  load?: DesignLoad;
  /** Export limit at the meter (kW); null / missing = no limit. */
  exportLimitKw?: number | null;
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
  protection: {
    dcSpd: string; acSpd: string; acMcb: string; dcIsolator: string; rccb: string; fuses: string | null;
    /** Several inverters only: the common breaker after the ACDB, for their combined current. */
    acMain?: string;
    /** Hybrid only: battery DC breaker / fuse, backup (EPS) MCB and RCCB, bypass changeover. */
    batteryBreaker?: string; backupMcb?: string; backupRccb?: string; changeover?: string;
  };
  earthing: { pit: string; purpose: string; connects: string[]; conductor: string }[];
  bom: BomLine[];
  score: CheckLevel;
  /** Shading loss string by string (null when the model has no per-section shade data). */
  stringShade: import("./stringshade").StringShade | null;
  /** Rear-side gain of a bifacial module (and what a bifacial one would give, for monofacial). */
  bifacial: import("./bifacial").BifacialResult;
  /** IAM, low-light and power-tolerance effect of the chosen module over the year. */
  moduleLoss?: import("./module-model").ModuleLosses;
  /** Hybrid / off-grid with a battery: sizing, checks, simulation and storage losses (absent otherwise). */
  battery?: BatteryResult;
  /** Set when the design was approved with the earlier rating rules and is shown with them. */
  oldRatings?: true;
  /** The rules it was approved with, when they are older than the current ones (ratings.ts RATING_RULES). */
  rules?: number;
}

// ---------------------------------------------------------------- battery results (filled by the battery engine)

/** Energy flows over a period (kWh), PVsyst storage-block style. */
export interface StorageFlows {
  pvKwh: number;            // PV AC output used by the simulation (design P50 profile)
  loadKwh: number;          // the site's use
  directKwh: number;        // PV used at once
  batInAcKwh: number;       // PV surplus sent to the battery (AC side, before the charger)
  batOutKwh: number;        // battery → loads (AC)
  exportKwh: number;
  importKwh: number;        // grid → loads, including grid top-up of the battery
  gridChargeKwh: number;    // grid → battery (top-up to the reserve)
  unusedKwh: number;        // E_Unused: PV lost to an export limit
  curtailedKwh: number;     // PV lost in power cuts with the battery full
  unservedKwh: number;      // critical load not served in power cuts (and all load off-grid)
  shedKwh: number;          // non-critical load switched off in power cuts
  chargerLossKwh: number;
  batteryLossKwh: number;   // round trip + self-discharge
  invLossKwh: number;       // battery → AC conversion
  dSocKwh: number;          // stored energy at the end − at the start
  throughputKwh: number;    // DC energy taken out of the battery
  selfConsumptionPct: number; // (direct + battery out) / PV
  solarFractionPct: number;   // share of the load met by solar (directly or through the battery)
  outageNeedKwh: number;      // critical energy needed in power cuts
  outageServedKwh: number;
  outageServedPct: number;
}

export interface StorageMonth extends StorageFlows {
  month: number; // 1–12
  days: number;
  /** Equivalent full cycles in the month. */
  efc: number;
  minSocPct: number;
  maxSocPct: number;
  /** State of charge (%) through a typical day, 48 half-hours from 00:00. */
  socDay: number[];
}

/** Typical-day dispatch simulation, 12 months × 48 half-hours (lib/energy/storage.ts). */
export interface StorageSim {
  months: StorageMonth[];
  annual: StorageFlows & { efcPerYear: number };
  /** Same PV and load without a battery: E_user = min(PV, load). */
  noBattery: { directKwh: number; exportKwh: number; importKwh: number; selfConsumptionPct: number; solarFractionPct: number };
  /** Low-sun day (PV × 0.4) in December and July: share (%) of the window from the floor to SOC max that solar alone refills. */
  lowSun?: { month: number; refillPct: number }[];
  /** Half-hours of the typical day with the grid down (0 = 00:00–00:30), for shading the SOC chart. */
  outageSlots: number[];
  /** SOC lines for the chart (%): charging stops at max; a cut may go down to min; with the grid up it stops at the floor (BACKUP: the reserve). */
  socMaxPct: number;
  socMinPct: number;
  floorPct: number;
  assumptions: string[];
}

/** One storage loss line, appended after the PV chain's E_Grid step (never changes the PV P50). */
export interface StorageLossItem { key: string; label: string; pct: number; kwh: number; note: string }

export interface BatteryResult {
  nomKwh: number;
  usableKwh: number;
  packV: number;
  packVMin: number;
  packVMax: number;
  reservePct: number;
  /** Backup hours at the critical load: from the reserve (new battery), from full, and at end of warranty. */
  backupHoursGuaranteed: number;
  backupHoursFull: number;
  backupHoursEol: number;
  sizing: { needKwh: number; formula: string; recommendedSeries: number; recommendedParallel: number };
  cRateCharge: number;
  cRateDischarge: number;
  chargeKw: number;
  dischargeKw: number;
  dcDesignA: number;
  cable: CableSize;
  breaker: string;
  /** Battery checks (also merged into the design's checks). */
  checks: Check[];
  /** null without an energy estimate. */
  sim: StorageSim | null;
  storageLosses: StorageLossItem[];
  life: { calendarYears: number; cycleYears: number; years: number; efcPerYear: number; limitedBy: "calendar" | "cycles" };
  strategy: BatteryStrategy;
  /** SOC limits used (%): charging stops at max; a power cut may go down to min. `reservePct` is the floor with the grid up. */
  socMaxPct: number;
  socMinPct: number;
  /** Efficiencies (%): charger, battery round trip, battery inverter, and AC → battery → AC overall. */
  eff: { chargerPct: number; batteryRoundTripPct: number; inverterPct: number; acToAcPct: number };
  /** The backup need used (saved, survey or defaults) and the typical-day cut times ("18:30–20:00", "none", "off-grid"). */
  backup: { criticalKw: number; hours: number; needKwh: number; cuts: string };
  /** Site load used by the simulation and where the monthly units came from. */
  load: { monthlyUnits: number; source: "design" | "survey" | "finance" | "pv-equal"; annualKwh: number; peakKw: number; avgKw: number };
  /** PVsyst-style system information box (hours null when not defined). */
  info: {
    pvKwp: number; clearDayPvKwh: number | null; maxUserKw: number; avgUserKw: number;
    chargeHoursFullSun: number | null; dischargeHoursAvgLoad: number | null; dischargeHoursCritical: number;
  };
  /** Lead-acid emptied faster than its 10-hour rate: the share of its energy it then gives (absent = all of it). */
  rateK?: number;
  /** The reserve was set by hand or held at its highest useful value (absent = worked out from the need). */
  reserveFrom?: "hand" | "cap";
  /** Battery cable sizes the designer can pick (A rating, drop at this run). */
  cableOptions: { auto: number; options: { mm2: number; amp: number; dropPct: number; ok: boolean }[] };
  /** Backup (EPS) output: kW, MCB and cable to the backup DB (absent without a backup port). */
  eps?: { kw: number; mcbA: number; /** Breaker type when it is not an MCB. */ dev?: "MCCB" | "ACB"; cable: CableSize };
  /** Grid present (false = OFF_GRID) and PV surplus may be exported (false = solar PCU or a 0 kW export limit). */
  grid?: boolean;
  exportAllowed?: boolean;
}
