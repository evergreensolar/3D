// Validation for equipment specs and saved electrical designs (API input).
import { z } from "zod";

const n = (min: number, max: number) => z.number().finite().min(min).max(max);
const str = (max = 120) => z.string().trim().min(1).max(max);

export const moduleSpecSchema = z.object({
  make: str(), model: str(), wp: n(50, 1000), tech: str(60), cells: z.string().max(60).default(""),
  voc: n(5, 120), isc: n(1, 30), vmp: n(5, 110), imp: n(1, 30),
  tkVoc: n(-1, 0), tkPmax: n(-1, 0), tkIsc: n(0, 0.2),
  lengthMm: n(500, 3500), widthMm: n(300, 2000), weightKg: n(1, 80),
  maxSeriesFuseA: n(5, 60), maxSystemV: n(600, 1500), dcr: z.boolean(), noct: n(30, 60).optional(), bifacial: z.boolean().optional(), bifaciality: n(0.3, 1).optional(), source: z.string().max(20).optional(), warrantyYears: n(1, 40).optional(), note: z.string().max(300).optional(),
  depthMm: n(1, 200).optional(), tolLowPct: n(-10, 10).optional(), tolUpPct: n(-10, 10).optional(),
  cellLayout: z.string().max(60).optional(), cellMm: z.tuple([n(10, 400), n(10, 400)]).optional(), nDiodes: z.number().int().min(1).max(12).optional(),
  frontSurface: z.string().max(60).optional(), dataSource: z.string().max(120).optional(), lidPct: n(0, 10).optional(),
  iam: z.array(z.tuple([n(0, 90), n(0, 1.2)])).max(30).optional(), lowLight: z.array(z.tuple([n(10, 1100), n(-30, 10)])).max(20).optional(),
  measured: z.array(z.object({ g: n(10, 1500), t: n(-40, 100), voc: n(0, 150), isc: n(0, 40), vmp: n(0, 150), imp: n(0, 40), pmp: n(0, 2000) })).max(20).optional(),
  diodeMaxA: n(1, 100).optional(),
  degr1Pct: n(0, 10).optional(), degrYrPct: n(0, 5).optional(), productWarrantyYears: n(1, 40).optional(), windPa: n(100, 20000).optional(), snowPa: n(100, 20000).optional(),
  datasheetNote: z.string().max(1200).optional(), fromFile: z.array(z.string().max(40)).max(80).optional(),
  diode: z.object({ rs: n(0, 20), rsh: n(1, 1e6), rsh0: n(1, 1e7).optional(), rshExp: n(0, 50).optional(), gamma: n(0.5, 3), muGamma: n(-0.05, 0.05).optional(), ncs: z.number().int().min(1).max(300), ncp: z.number().int().min(1).max(10).optional(), muIscMa: n(-50, 50).optional() }).optional(),
}).refine((m) => m.vmp < m.voc && m.imp < m.isc, { message: "Vmp must be below Voc and Imp below Isc" });

export const BATTERY_CHEMS = ["LFP", "LEAD_ACID_TUBULAR", "LEAD_ACID_VRLA"] as const;
export const BMS_COMMS = ["CAN", "RS485", "NONE"] as const;

/** Battery input of a hybrid inverter / PCU (datasheet values). */
const inverterBatterySchema = z.object({
  bus: z.enum(["LV", "HV"]), chems: z.array(z.enum(BATTERY_CHEMS)).min(1).max(3),
  vMin: n(10, 1500), vMax: n(10, 1500), vNom: n(10, 1500).optional(),
  maxChargeA: n(1, 1000), maxDischargeA: n(1, 1000), maxChargeKw: n(0.1, 500), maxDischargeKw: n(0.1, 500),
  chargeEffPct: n(80, 100).optional(), dischargeEffPct: n(80, 100).optional(),
  bmsComm: z.array(z.enum(BMS_COMMS)).max(3), gridCharge: z.boolean(),
});

export const inverterSpecSchema = z.object({
  make: str(), model: str(), phase: z.union([z.literal(1), z.literal(3)]), acKw: n(0.5, 250), maxAcA: n(1, 400),
  maxDcV: n(100, 1500), mpptMinV: n(10, 1000), mpptMaxV: n(50, 1500), startV: n(10, 1000),
  mpptCount: z.number().int().min(1).max(20), stringsPerMppt: z.number().int().min(1).max(10),
  maxInputA: n(1, 100), maxIscA: n(1, 120), effPct: n(80, 99.9), maxDcKw: n(0.5, 400).optional(), nomDcV: n(50, 1500).optional(), source: z.string().max(20).optional(), note: z.string().max(300).optional(),
  acV: n(100, 1000).optional(), nomAcA: n(0.5, 400).optional(), maxAcKw: n(0.5, 300).optional(), euroEffPct: n(80, 99.9).optional(),
  effCurve: z.array(z.tuple([n(0, 150), n(0, 100)])).max(20).optional(), thresholdW: n(0, 5000).optional(),
  derate: z.object({ fullC: n(-20, 100).optional(), nomC: n(-20, 100).optional(), limC: n(-20, 100).optional(), limKw: n(0, 300).optional(), offC: n(-20, 120).optional() }).optional(),
  pfMin: n(0.3, 1).optional(), nightLossW: n(0, 500).optional(),
  widthMm: n(50, 3000).optional(), heightMm: n(50, 3000).optional(), depthMm: n(20, 2000).optional(), weightKg: n(1, 2000).optional(),
  transformer: z.string().max(40).optional(), nInputs: z.number().int().min(1).max(60).optional(), dcTotalA: n(1, 1000).optional(), nomDcKw: n(0.5, 400).optional(),
  dataSource: z.string().max(120).optional(), phaseNote: z.string().max(400).optional(),
  dcPerMppt: z.boolean().optional(), dcNote: z.string().max(400).optional(), pvNote: z.string().max(400).optional(), datasheetNote: z.string().max(1200).optional(), fromFile: z.array(z.string().max(40)).max(80).optional(),
  // hybrid / battery side (optional: older inverters have none of these and are grid-tie)
  topology: z.enum(["grid-tie", "hybrid", "off-grid-pcu"]).optional(),
  coupling: z.enum(["DC", "AC"]).optional(),
  battery: inverterBatterySchema.optional(),
  backup: z.object({ kw: n(0, 500), peakKva: n(0, 1000).optional(), peakS: n(0, 600).optional(), switchMs: n(0, 10000), port: z.enum(["EPS", "UPS", "full-home", "none"]) }).optional(),
  exportLimit: z.boolean().optional(),
  parallelMax: z.number().int().min(1).max(20).optional(),
}).refine((i) => i.mpptMinV < i.mpptMaxV && i.mpptMaxV <= i.maxDcV, { message: "MPPT range must be inside the max DC voltage" })
  .refine((i) => !i.battery || i.battery.vMin < i.battery.vMax, { message: "Battery voltage: the lowest must be below the highest" })
  .refine((i) => !(i.topology === "hybrid" || i.topology === "off-grid-pcu") || !!i.battery, { message: "A hybrid inverter or PCU needs its battery input values (voltage window, charge and discharge current)" });

/** One battery module / block (Library → Batteries). */
export const batterySpecSchema = z.object({
  make: str(), model: str(), chem: z.enum(BATTERY_CHEMS), bus: z.enum(["LV", "HV"]),
  nomV: n(2, 1000), vMin: n(1, 1000), vMax: n(2, 1200), ah: n(1, 2000), kwh: n(0.01, 500),
  dodPct: n(10, 100), maxChargeA: n(0.1, 2000), maxDischargeA: n(0.1, 3000), peakDischargeA: n(0.1, 5000).optional(),
  rtePct: n(50, 100), cycles: z.number().int().min(50).max(30000), cyclesAtDodPct: n(10, 100),
  calendarYears: n(1, 40), calendarRefC: n(0, 50), warrantyYears: n(0, 30), eolPct: n(30, 100), selfDischargePctMonth: n(0, 30),
  bms: z.boolean(), bmsComm: z.array(z.enum(BMS_COMMS)).max(3), seriesMax: z.number().int().min(1).max(64), parallelMax: z.number().int().min(1).max(64),
  tempMinC: n(-40, 40), tempMaxC: n(10, 90),
  weightKg: n(0.5, 5000).optional(), widthMm: n(10, 5000).optional(), heightMm: n(10, 5000).optional(), depthMm: n(10, 5000).optional(),
  ip: z.string().trim().max(20).optional(), ventilation: z.boolean().optional(),
  source: z.enum(["generic", "datasheet"]).optional(), note: z.string().max(300).optional(), datasheetNote: z.string().max(1200).optional(),
})
  .refine((b) => b.vMin < b.nomV && b.nomV < b.vMax, { message: "Battery voltage: empty < nominal < full" })
  .refine((b) => Math.abs(b.kwh - (b.nomV * b.ah) / 1000) <= 0.1 * ((b.nomV * b.ah) / 1000), { message: "Energy (kWh) should be about nominal V × Ah ÷ 1000" })
  .refine((b) => b.tempMinC < b.tempMaxC, { message: "Temperature range: the lowest must be below the highest" });

export const EQUIPMENT_KINDS = ["module", "inverter", "battery"] as const;
export type EquipmentKind = (typeof EQUIPMENT_KINDS)[number];
export const isEquipmentKind = (k: unknown): k is EquipmentKind => typeof k === "string" && (EQUIPMENT_KINDS as readonly string[]).includes(k);
/** The validator for one kind of Library item. */
export function specSchemaFor(kind: EquipmentKind) {
  return kind === "module" ? moduleSpecSchema : kind === "inverter" ? inverterSpecSchema : batterySpecSchema;
}
/** Equipment.rating: module Wp · inverter rated AC W · battery nominal Wh of one module. */
export function ratingFor(kind: EquipmentKind, spec: { wp?: number; acKw?: number; kwh?: number }): number {
  return kind === "module" ? spec.wp! : kind === "inverter" ? spec.acKw! * 1000 : Math.round(spec.kwh! * 1000);
}

const criticalLoadSchema = z.object({ what: z.string().trim().min(1).max(60), watts: n(1, 50000), qty: z.number().int().min(1).max(100), hours: n(0, 24) });
const CUT_TIMES = ["MORNING", "DAY", "EVENING", "NIGHT"] as const;
/** Battery bank, backup need and site load of a hybrid / off-grid design (all optional; on-grid designs have none). */
const designBatterySchema = z.object({
  id: z.string().max(40).nullable(), spec: batterySpecSchema,
  series: z.number().int().min(1).max(32), parallel: z.number().int().min(1).max(16),
  strategy: z.enum(["SELF_USE", "BACKUP", "TOU"]),
  socMaxPct: n(50, 100).optional(), socMinPct: n(0, 60).optional(), reservePct: n(0, 100).nullable().optional(),
  gridChargeToReserve: z.boolean().optional(),
  touWindow: z.tuple([n(0, 24), n(0, 24)]).optional(),
  runM: n(0.5, 100), mm2: n(1, 400).nullable().optional(), tempC: n(-10, 60).optional(),
}).refine((b) => (b.socMinPct ?? 0) < (b.socMaxPct ?? 100), { message: "Battery: the lowest charge must be below the highest" })
  // the highest charge must leave room above the normal-use floor (lead-acid 70 %, lithium 20 %; lib/engineering/battery.ts batteryDefaults)
  .refine((b) => b.socMaxPct == null || b.socMaxPct >= (b.spec.chem === "LFP" ? 20 : 70), { message: "Battery: the highest charge must be at least the normal-use floor (70 % for lead-acid)" });
const designBackupSchema = z.object({
  criticalKw: n(0.05, 500), hours: n(0.25, 72),
  criticalLoads: z.array(criticalLoadSchema).max(40).optional(),
  epsRunM: n(1, 300).optional(), cutsPerDay: n(0, 24).optional(), cutHoursPerDay: n(0, 24).optional(),
  cutTimes: z.array(z.enum(CUT_TIMES)).max(4).optional(),
});
const designLoadSchema = z.object({ monthlyUnits: n(1, 1_000_000).nullable(), shape: z.enum(["RESIDENTIAL", "COMMERCIAL"]), seasonal: z.boolean() });

const rearSchema = z.object({ surface: z.enum(["concrete", "white", "tin", "tiles", "ground", "custom"]), albedo: n(0.05, 0.9), heightM: n(0, 10).nullable() });
const vec = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
export const engineeringSchema = z.object({
  version: z.literal(1),
  moduleId: z.string().nullable(), module: moduleSpecSchema,
  inverterId: z.string().nullable(), inverter: inverterSpecSchema,
  inverterCount: z.number().int().min(1).max(20),
  mppts: z.array(z.object({ strings: z.array(z.object({ segments: z.array(z.object({ group: z.string().max(4), count: z.number().int().min(0).max(60) })).max(8) })).max(12) })).max(200),
  groups: z.array(z.object({ id: z.string().max(4), label: z.string().max(60), tilt: n(0, 90), azimuth: n(0, 360), count: z.number().int().min(0).max(5000), normal: vec, mount: z.enum(["flush", "elevated"]).optional(), heightM: n(0, 60).nullable().optional() })).max(26),
  dcRunM: n(1, 500), acRunM: n(1, 500), acCable: z.enum(["cu", "al", "cu-flex"]).optional(),
  acMm2: n(1, 400).nullable().optional(), acCores: z.string().max(6).nullable().optional(), dcMm2: n(1, 50).nullable().optional(),
  site: z.object({ minC: n(-30, 30), maxAmbC: n(20, 55) }),
  earthing: z.object({ pits: z.number().int().min(3).max(10), laType: z.enum(["conventional", "ese"]), material: z.enum(["copper", "gi"]).optional() }),
  mounting: z.enum(["elevated", "flush"]).optional(),
  rear: rearSchema.optional(),
  // per panel group: tin shed / flush vs raised structure
  mounts: z.record(z.string().regex(/^[A-Z]{1,2}$/), z.object({ mounting: z.enum(["elevated", "flush"]), rear: rearSchema })).optional(),
  // hybrid / battery (optional; missing = on-grid, as every design saved before)
  systemType: z.enum(["ON_GRID", "HYBRID", "OFF_GRID"]).optional(),
  battery: designBatterySchema.optional(),
  backup: designBackupSchema.optional(),
  load: designLoadSchema.optional(),
  exportLimitKw: n(0, 1000).nullable().optional(),
});
