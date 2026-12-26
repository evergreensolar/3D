// Battery side of a hybrid / off-grid design: bank sizing (PVsyst §8.4: the energy below the upper SOC must cover the
// critical load over the longest outage), the reserve kept for power cuts, compatibility checks against the hybrid
// inverter, battery DC cable and breaker, the backup (EPS) side, BOM lines, the typical-day dispatch simulation
// (lib/energy/storage.ts), the PVsyst-style storage loss block and battery life. Pure / isomorphic (no DB, no DOM).
// Called from calc.ts evaluate() only for HYBRID / OFF_GRID designs with a battery: an on-grid design never gets here.
//
// "[ours]" values are portal engineering choices, not PVsyst data:
//   k_eol 0.80 (size for end-of-warranty capacity), k_rate 0.85 for lead-acid discharged faster than C10,
//   η_bc = η_bd = √(battery round trip), charger 97 % DC-coupled / 95 % AC-coupled, LFP SOC 10–95 %, lead-acid 30–100 %.
import { PROFILE_HOURS } from "@/lib/energy/model";
import { loadProfile, resolveMonthlyUnits, DAYS_IN_MONTH, type LoadProfile, type MonthlyUnitsSource } from "@/lib/energy/loadprofile";
import { batteryLife, outageFit, outageMask, outageText, simulateStorage, SLOT_H, SLOTS, type StorageEff, type StorageParams } from "@/lib/energy/storage";
import { acBreaker, backupResidualText, breakerText, AC_CABLE_FLEX_BIG, type Breaker } from "./ratings";
import { defaultBackup, defaultLoad } from "./supply";
import { BATTERY_CHEM_LABEL, isLeadAcid, takesBattery } from "./types";
import type {
  BatteryResult, BatterySpec, BatteryStrategy, BomLine, CableSize, Check, CheckLevel, DesignBackup, DesignBattery, DesignLoad,
  EngineeringDesign, InverterSpec, SiteBackup, StorageLossItem, StorageSim, SystemType,
} from "./types";

// ---------------------------------------------------------------- constants

/** Size for the capacity left at the end of the warranty [ours]. */
export const K_EOL = 0.8;
/** Lead-acid discharged faster than its C10 rating gives less (Peukert) [ours]. */
export const K_RATE_LEAD = 0.85;
const RHO_CU = 0.0225; // Ω·mm²/m at ~70 °C (same as calc.ts)
/**
 * Battery cable: Cu flexible single core (IS 694 class 5 conductor), 90 °C rubber / XLPE insulation (battery / welding
 * cable), the two cables touching in free air, derated for 40 °C [ours]: mm², A.
 */
export const BAT_CABLE: [number, number][] = [[16, 100], [25, 130], [35, 160], [50, 195], [70, 250], [95, 300], [120, 350]];
export const DC_BREAKERS = [63, 80, 100, 125, 160, 200, 250, 315, 400];
const MCBS = [6, 10, 16, 20, 25, 32, 40, 50, 63, 80, 100, 125];
const RCCBS = [25, 40, 63, 80, 100];
const CHANGEOVERS = [32, 40, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3200];
/** Cu flexible multicore PVC (IS 694, derated) — same table as the AC "cu-flex" cable in calc.ts. */
const EPS_CABLE: [number, number][] = [[1.5, 15], [2.5, 20], [4, 27], [6, 34], [10, 46], [16, 62], [25, 80], [35, 99]];
const BAT_DROP_MAX = 1; // %
const EPS_DROP_MAX = 1.5; // %
const STD = (sizes: number[], min: number) => sizes.find((s) => s >= min - 1e-9) ?? sizes[sizes.length - 1];

const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;
const f1 = (x: number) => r1(x).toString();
const f2 = (x: number) => x.toFixed(2);
const pc = (x: number) => `${Math.round(x * 100)} %`;

// ---------------------------------------------------------------- defaults and efficiencies

/** SOC limits by chemistry (%): max (charging stops), min (lowest in a cut), normal-use floor for SELF_USE / TOU. */
export function batteryDefaults(spec: Pick<BatterySpec, "chem">) {
  return isLeadAcid(spec.chem)
    ? { socMaxPct: 100, socMinPct: 30, normalFloorPct: 70 } // shallow daily use protects tubular plates
    : { socMaxPct: 95, socMinPct: 10, normalFloorPct: 20 }; // PVsyst max 95 / min 20; absolute 10 is ours
}

/** Charger, battery and battery-inverter efficiencies (fractions) for this inverter and battery. */
export function storageEff(inv: Pick<InverterSpec, "battery" | "coupling">, spec: Pick<BatterySpec, "rtePct">): StorageEff {
  const ch = (inv.battery?.chargeEffPct ?? (inv.coupling === "AC" ? 95 : 97)) / 100;
  const invEff = (inv.battery?.dischargeEffPct ?? 95) / 100;
  const b = Math.sqrt(Math.min(100, Math.max(1, spec.rtePct)) / 100);
  return { ch, bc: b, bd: b, inv: invEff };
}

/** Energy the critical loads need in one cut (kWh): the list of loads (W × qty × h) when given, else kW × hours. */
export function backupNeedKwh(b: Pick<DesignBackup, "criticalKw" | "hours" | "criticalLoads">) {
  const list = (b.criticalLoads ?? []).reduce((s, l) => s + (l.watts * l.qty * l.hours) / 1000, 0);
  return list > 0 ? list : Math.max(0, b.criticalKw) * Math.max(0, b.hours);
}

/** The pack: series × parallel modules. */
export function packOf(spec: BatterySpec, series: number, parallel: number) {
  const ns = Math.max(1, Math.round(series)), np = Math.max(1, Math.round(parallel));
  return { series: ns, parallel: np, count: ns * np, nomKwh: ns * np * spec.kwh, packV: ns * spec.nomV, packVMin: ns * spec.vMin, packVMax: ns * spec.vMax, ah: np * spec.ah };
}

/** Modules in series for the inverter's battery input: LV → ceil(bus V ÷ module V); HV → the fewest whose empty V reaches the inverter's minimum. */
export function seriesFor(spec: BatterySpec, inv: Pick<InverterSpec, "battery">) {
  const port = inv.battery;
  let ns: number;
  if (spec.bus === "LV") ns = Math.ceil((port?.bus === "LV" ? port.vNom ?? 48 : 48) / spec.nomV - 1e-9);
  else ns = Math.ceil((port?.vMin ?? 150) / spec.vMin - 1e-9);
  return Math.max(1, Math.min(spec.seriesMax, ns));
}

export interface BankSizing {
  needKwh: number;
  /** Nominal kWh the need asks for (after the SOC window, efficiencies, end of life and rate factor). */
  requiredKwh: number;
  series: number;
  parallel: number;
  kRate: number;
  formula: string;
}

/**
 * PVsyst §8.4: E_nom,req = E_need ÷ ((SOC_max − SOC_min) · η_bd · η_inv · k_eol · k_rate); series from the inverter's
 * battery window; strings in parallel = ceil(E_nom,req ÷ (series × module kWh)), at most the module's parallel limit.
 */
export function sizeBank(spec: BatterySpec, inv: Pick<InverterSpec, "battery" | "coupling">, backup: Pick<DesignBackup, "criticalKw" | "hours" | "criticalLoads">, o: { socMaxPct?: number; socMinPct?: number } = {}): BankSizing {
  const def = batteryDefaults(spec);
  const win = ((o.socMaxPct ?? def.socMaxPct) - (o.socMinPct ?? def.socMinPct)) / 100;
  const e = storageEff(inv, spec);
  const need = backupNeedKwh(backup);
  const ns = seriesFor(spec, inv);
  const iDis = (backup.criticalKw * 1000) / (ns * spec.nomV * e.inv);
  const kRate = isLeadAcid(spec.chem) && iDis > spec.ah / 10 ? K_RATE_LEAD : 1;
  const den = Math.max(1e-6, win * e.bd * e.inv * K_EOL * kRate);
  const req = need / den;
  const np = Math.max(1, Math.min(spec.parallelMax, Math.ceil(req / (ns * spec.kwh) - 1e-9)));
  const nom = ns * np * spec.kwh;
  return {
    needKwh: need, requiredKwh: req, series: ns, parallel: np, kRate,
    formula: `${f2(need)} kWh ÷ (SOC window ${f2(win)} × η battery ${f2(e.bd)} × η inverter ${f2(e.inv)} × end of life ${f2(K_EOL)}${kRate < 1 ? ` × rate ${f2(kRate)}` : ""}) = ${f2(req)} kWh → ${ns} in series × ${np} in parallel × ${spec.kwh} kWh = ${f2(nom)} kWh`,
  };
}

/** A battery bank for a design, sized for the backup need (BACKUP strategy, battery beside the inverter). */
export function suggestBattery(spec: BatterySpec & { id?: string }, inv: InverterSpec, backup: DesignBackup, o: { id?: string | null; strategy?: BatteryStrategy; runM?: number } = {}): DesignBattery {
  const { id, ...s } = spec;
  const z = sizeBank(s, inv, backup);
  return { id: o.id ?? id ?? null, spec: s, series: z.series, parallel: z.parallel, strategy: o.strategy ?? "BACKUP", runM: o.runM ?? 2 };
}

/** The backup need of a design (saved, else from the survey, else the portal defaults). */
export const resolveBackup = (d: Pick<EngineeringDesign, "backup">, site?: SiteBackup | null): DesignBackup => d.backup ?? defaultBackup(site ?? null);
/** The site load of a design (saved, else the survey's monthly units, home shape, seasonal). */
export const resolveLoad = (d: Pick<EngineeringDesign, "load">, monthlyUnits?: number | null): DesignLoad => d.load ?? defaultLoad({ monthlyUnits: monthlyUnits ?? null });

// ---------------------------------------------------------------- power, cable, protection

/** Charge / discharge power (kW, AC side) of the bank through this inverter, and how many inverters share it. */
export function batteryPower(spec: BatterySpec, b: Pick<DesignBattery, "series" | "parallel">, inv: InverterSpec, nInv = 1) {
  const p = packOf(spec, b.series, b.parallel);
  const e = storageEff(inv, spec);
  const units = nInv > 1 && nInv <= (inv.parallelMax ?? 1) ? nInv : 1;
  const port = inv.battery;
  const packCh = (p.parallel * spec.maxChargeA * p.packV) / 1000;
  const packDis = (p.parallel * spec.maxDischargeA * p.packV * e.inv) / 1000;
  const chargeKw = Math.min(packCh, port ? units * Math.min(port.maxChargeKw, (port.maxChargeA * p.packV) / 1000) : packCh);
  const dischargeKw = Math.min(packDis, port ? units * Math.min(port.maxDischargeKw, (port.maxDischargeA * p.packV * e.inv) / 1000) : Math.min(packDis, inv.acKw * nInv));
  return { chargeKw, dischargeKw, packChargeKw: packCh, packDischargeKw: packDis, units };
}

/** Battery DC cable and breaker: I_design = 1.25 × P_dis ÷ (pack V empty × η_inv), or 1.25 × the charge current when that is larger; breaker ≥ I_design; cable ≥ breaker with ≤ 1 % drop. */
export function batteryCable(o: { dischargeKw: number; chargeKw?: number; packVMin: number; packV: number; etaInv: number; runM: number; mm2?: number | null; bus: "LV" | "HV"; packVMax: number }) {
  const iMax = Math.max((o.dischargeKw * 1000) / (Math.max(1, o.packVMin) * o.etaInv), ((o.chargeKw ?? 0) * 1000) / Math.max(1, o.packV));
  const designA = 1.25 * iMax;
  const breakerA = STD(DC_BREAKERS, designA);
  const drop = (mm2: number) => ((2 * o.runM * RHO_CU * designA) / (mm2 * Math.max(1, o.packV))) * 100;
  const auto = BAT_CABLE.find(([mm2, amp]) => amp >= breakerA && drop(mm2) <= BAT_DROP_MAX)?.[0] ?? BAT_CABLE[BAT_CABLE.length - 1][0];
  const mm2 = o.mm2 && BAT_CABLE.some(([s]) => s === o.mm2) ? o.mm2 : auto;
  const amp = BAT_CABLE.find(([s]) => s === mm2)?.[1] ?? 0;
  const breaker = o.bus === "LV"
    ? `2-pole DC MCCB / class-T fuse ${breakerA} A, ≥ 125 V DC, Icu ≥ 10 kA`
    : `2-pole DC MCB / gPV fuse ${breakerA} A, ≥ ${Math.ceil(1.2 * o.packVMax)} V DC, 10 kA`;
  const cable: CableSize = { label: "Battery DC", mm2, designA, dropPct: drop(mm2), lengthM: o.runM, spec: `2 × 1C × ${mm2} mm² Cu flexible (IS 694 class 5), red / black, crimped lugs` };
  return { iMaxA: iMax, designA, breakerA, breaker, cable, autoMm2: auto, ampacityA: amp, options: BAT_CABLE.map(([s, a]) => ({ mm2: s, amp: a, dropPct: r2(drop(s)), ok: a >= breakerA })) };
}

/** Backup (EPS) output: MCB, RCCB, bypass changeover and the cable to the backup DB. Null without a backup port. */
export function epsSide(inv: InverterSpec, o: { units: number; runM: number; grid: boolean; /** Ratings as approved earlier. */ old?: boolean }) {
  const bk = inv.backup;
  if (!bk || bk.port === "none" || !(bk.kw > 0)) return null;
  const kw = bk.kw * o.units;
  const three = inv.phase === 3;
  const iA = (kw * 1000) / (three ? 3 * 230 : 230);
  const br: Breaker = o.old ? { kind: "MCB", a: STD(MCBS, 1.25 * iA) } : acBreaker(1.25 * iA);
  const mcbA = br.a;
  const v = three ? 415 : 230;
  const drop = (mm2: number) => (((three ? Math.sqrt(3) : 2) * o.runM * iA * RHO_CU) / (mm2 * v)) * 100;
  // sizes above the usual list are used only when the breaker needs them
  const table = !o.old && EPS_CABLE[EPS_CABLE.length - 1][1] < mcbA ? [...EPS_CABLE, ...AC_CABLE_FLEX_BIG] : EPS_CABLE;
  const [mm2, ampacityA] = table.find(([s, a]) => a >= mcbA && drop(s) <= EPS_DROP_MAX) ?? table[table.length - 1];
  const poles = three ? "4-pole" : "2-pole";
  const cores = three ? "4C" : "3C";
  return {
    kw, mcbA, iA, kind: br.kind, ampacityA,
    mcb: `${breakerText(br, poles)} (backup DB)`,
    rccb: o.old ? `${poles} RCCB ${STD(RCCBS, mcbA)} A, 30 mA, Type A (backup DB — check the inverter's neutral–earth link on backup)` : backupResidualText(mcbA, poles),
    changeover: o.grid ? `Manual bypass changeover ${poles} ${STD(o.old ? CHANGEOVERS.slice(0, 6) : CHANGEOVERS, mcbA)} A, on-load — runs the critical loads from the grid while the inverter is serviced` : null,
    cable: { label: "Backup (EPS) AC", mm2, designA: 1.25 * iA, dropPct: drop(mm2), lengthM: o.runM, spec: `${cores} × ${mm2} mm² Cu flexible PVC, 1.1 kV (IS 694), in conduit` } as CableSize,
  };
}

/** BOM wording of the inverter: "Hybrid inverter" / "Solar PCU" with its battery window and backup, else "Grid-tie inverter". */
export function inverterBomItem(inv: InverterSpec): { item: string; extra: string } {
  if (!takesBattery(inv)) return { item: "Grid-tie inverter", extra: "" };
  const b = inv.battery, k = inv.backup;
  return {
    item: inv.topology === "off-grid-pcu" ? "Solar PCU (off-grid inverter)" : "Hybrid inverter",
    extra: `${b ? ` · battery ${b.bus} ${b.vMin}–${b.vMax} V` : ""}${k && k.port !== "none" ? ` · backup ${k.kw} kW` : ""}`,
  };
}

// ---------------------------------------------------------------- PV and load on the 48 half-hours

/**
 * PV AC energy (kWh) per half-hour of each month's typical day from the design's P50 profile (kW per kWp at the
 * profile hours, 05:00–19:00), for `kwp`, capped at the inverters' AC rating.
 */
export function pvSlots(profile: number[][], kwp: number, acKwTotal: number, hours: number[] = PROFILE_HOURS): number[][] {
  return Array.from({ length: 12 }, (_, m) => {
    const out = new Array<number>(SLOTS).fill(0);
    (profile[m] ?? []).forEach((p, i) => {
      const s = Math.round((hours[i] ?? 5 + i * SLOT_H) / SLOT_H);
      if (s >= 0 && s < SLOTS) out[s] += Math.min(Math.max(0, p) * kwp, acKwTotal > 0 ? acKwTotal : Infinity) * SLOT_H;
    });
    return out;
  });
}

// ---------------------------------------------------------------- storage loss block

/**
 * PVsyst p. 55 storage block, after the PV chain's E_Grid (never changes the PV P50): % of the PV AC output and kWh,
 * every key once.
 */
export function storageLosses(sim: StorageSim): StorageLossItem[] {
  const a = sim.annual, pv = a.pvKwh;
  const p = (x: number) => (pv > 0 ? r2((x / pv) * 100) : 0);
  const used = a.batInAcKwh + a.directKwh;
  const stored = used > 0 ? (a.batInAcKwh / used) * 100 : 0;
  const dcIn = (a.batInAcKwh + a.gridChargeKwh) - a.chargerLossKwh;
  return [
    { key: "split", label: "Stored / direct split", pct: 0, kwh: Math.round(a.batInAcKwh), note: `Stored ${Math.round(stored)} % / Direct use ${Math.round(100 - stored)} % of the PV used on site` },
    { key: "chargerLoss", label: "Battery IN, charger loss", pct: p(a.chargerLossKwh), kwh: r1(a.chargerLossKwh), note: "PV surplus (and any grid top-up) → battery" },
    { key: "dSoc", label: "Battery stored energy balance (ΔSOC)", pct: p(a.dSocKwh), kwh: r1(a.dSocKwh), note: "Charge at the end of the typical days − at the start (settled, so about 0)" },
    { key: "batteryLoss", label: "Battery global loss", pct: p(a.batteryLossKwh), kwh: r1(a.batteryLossKwh), note: `${dcIn > 0 ? f1((a.batteryLossKwh / dcIn) * 100) : "0"} % of the battery contribution; round trip and self-discharge` },
    { key: "invLoss", label: "Battery OUT, inverter loss", pct: p(a.invLossKwh), kwh: r1(a.invLossKwh), note: "Battery → AC loads" },
    { key: "unused", label: "Unused (export limit)", pct: p(a.unusedKwh), kwh: r1(a.unusedKwh), note: "PV that may not be exported (export limit, or a PCU that never exports) once the battery is full (E_Unused)" },
    { key: "curtailed", label: "Curtailed during power cuts (battery full)", pct: p(a.curtailedKwh), kwh: r1(a.curtailedKwh), note: "In a cut only the critical load runs; the inverter backs off when the battery is full" },
    { key: "unserved", label: "Unserved critical load during cuts", pct: 0, kwh: r1(a.unservedKwh), note: "Load the battery could not carry (kWh; not a share of PV)" },
  ];
}

// ---------------------------------------------------------------- evaluation

export interface BatteryContext {
  systemType: SystemType;
  inv: InverterSpec;
  nInv: number;
  dcKwp: number;
  /** The design's P50 AC profile (kW per kWp, PROFILE_HOURS) and its clear-day profile; null without an energy estimate. */
  profile: number[][] | null;
  profileClear?: number[][] | null;
  days?: number[];
  /** The design's P50 (units a year), for the "consumption unknown" fallback. */
  pvAnnualKwh?: number | null;
  /** Survey: monthly units and backup block. */
  surveyUnits?: number | null;
  surveyBackup?: SiteBackup | null;
  /** Project finance monthly units. */
  financeUnits?: number | null;
  /** A design approved before (ratings.ts RATING_RULES): its hours and ratings as approved. */
  oldRatings?: boolean;
}

export interface BatteryEval {
  result: BatteryResult;
  checks: Check[];
  cables: CableSize[];
  protection: { batteryBreaker: string; backupMcb?: string; backupRccb?: string; changeover?: string };
  bom: BomLine[];
  /** Added to the AC earth pit (E2). */
  earthing: string[];
}

/** Everything about the battery of a HYBRID / OFF_GRID design with a battery bank. */
export function evaluateBattery(d: EngineeringDesign & { battery: DesignBattery }, ctx: BatteryContext): BatteryEval {
  const bat = d.battery, spec = bat.spec, inv = ctx.inv, port = inv.battery;
  const grid = ctx.systemType !== "OFF_GRID";
  // an Indian solar PCU charges from the grid but never feeds it: no net export
  const pcuNoExport = inv.topology === "off-grid-pcu";
  const checks: Check[] = [];
  const add = (level: CheckLevel, title: string, detail: string) => checks.push({ level, title: `Battery: ${title}`, detail });
  const def = batteryDefaults(spec);
  const socMax = (bat.socMaxPct ?? def.socMaxPct) / 100;
  const socMin = Math.min(socMax - 0.05, (bat.socMinPct ?? def.socMinPct) / 100);
  const backup = resolveBackup(d, ctx.surveyBackup);
  const pCrit = Math.max(0.01, backup.criticalKw);
  const e = storageEff(inv, spec);
  const pk = packOf(spec, bat.series, bat.parallel);
  const E = pk.nomKwh;
  const outK = e.bd * e.inv;
  const sizing = sizeBank(spec, inv, backup, { socMaxPct: socMax * 100, socMinPct: socMin * 100 });
  const need = sizing.needKwh;
  const lead = isLeadAcid(spec.chem);
  // a lead-acid string emptied faster than its 10-hour rate gives less: the hours use the factor the sizing uses
  const perStringA = (pCrit * 1000) / (pk.packV * e.inv * pk.parallel);
  const kRate = !ctx.oldRatings && lead && perStringA > spec.ah / 10 + 1e-9 ? K_RATE_LEAD : 1;
  const outBk = outK * kRate;

  // reserve (BACKUP): enough above the minimum to carry the need in a cut, leaving at least 15 % below SOC max for daily use
  // (off-grid there is no grid-up state: the battery may use its whole window every day, floor = minimum)
  const computed = socMin + need / Math.max(1e-6, E * outBk);
  const cap = Math.max(socMin, socMax - 0.15);
  const userReserve = bat.reservePct != null ? Math.min(socMax, Math.max(socMin, bat.reservePct / 100)) : null;
  const reserve = userReserve ?? Math.min(cap, computed);
  const wantFloor = bat.strategy === "BACKUP" ? reserve : Math.max(socMin, userReserve ?? def.normalFloorPct / 100);
  // the floor always lies inside the SOC window the designer set
  const floor = grid ? Math.min(socMax, Math.max(socMin, wantFloor)) : socMin;
  if (grid && bat.strategy === "BACKUP" && userReserve === null && computed > cap) add("warn", "reserve capped", `Carrying ${f1(need)} kWh in a cut would need ${pc(computed)} kept in reserve; it is held at ${pc(cap)} so the battery still does some daily work. Add battery capacity for the full backup time.`);
  if (grid && bat.strategy !== "BACKUP" && wantFloor > socMax - 0.05) add("warn", "no room for daily use", `The highest charge (${pc(socMax)}) is at or below the ${pc(wantFloor)} normal-use floor, so with the grid up the battery does no daily work. Raise the highest charge or use the BACKUP strategy.`);
  const hoursAt = (from: number) => Math.max(0, ((from - socMin) * E * outBk) / pCrit);
  const backupHoursFull = hoursAt(socMax), backupHoursEol = backupHoursFull * (spec.eolPct / 100);
  // off-grid: the autonomy from a full battery (no reserve is kept)
  const backupHoursGuaranteed = grid ? hoursAt(floor) : backupHoursFull;

  // power and C-rates
  const pw = batteryPower(spec, bat, inv, ctx.nInv);
  const cRateCharge = E > 0 ? pw.chargeKw / E : 0, cRateDischarge = E > 0 ? pw.dischargeKw / E : 0;

  // 1–3: battery port, chemistry, bus
  if (!takesBattery(inv) || !port) add("fail", "inverter has no battery port", `${inv.make} ${inv.model} is a grid-tie inverter. A ${ctx.systemType === "OFF_GRID" ? "off-grid" : "hybrid"} system needs a hybrid inverter or a solar PCU with a battery input — pick one in the Inverter card.`);
  else {
    if (!port.chems.includes(spec.chem)) add("fail", "battery type not supported", `${BATTERY_CHEM_LABEL[spec.chem]} is not in the inverter's list (${port.chems.map((c) => BATTERY_CHEM_LABEL[c]).join(", ")}); it would charge it wrongly.`);
    if (port.bus !== spec.bus) add("fail", `${spec.bus} battery on a ${port.bus} inverter`, `The inverter takes a ${port.bus === "LV" ? "low-voltage (48 V class)" : "high-voltage (series stack)"} battery; ${spec.make} ${spec.model} is ${spec.bus === "LV" ? "a 48 V class module" : "an HV stack module"}.`);
    // 4: voltage window
    if (pk.packVMin < port.vMin - 1e-9 || pk.packVMax > port.vMax + 1e-9) add("fail", "voltage outside the inverter's window", `Pack ${f1(pk.packVMin)}–${f1(pk.packVMax)} V (${pk.series} × ${spec.vMin}–${spec.vMax} V) vs the inverter's battery input ${port.vMin}–${port.vMax} V.`);
    else add("ok", "voltage window", `Pack ${f1(pk.packVMin)}–${f1(pk.packVMax)} V, nominal ${f1(pk.packV)} V, inside the inverter's ${port.vMin}–${port.vMax} V.`);
  }
  // 5: series / parallel limits
  if (pk.series > spec.seriesMax || pk.parallel > spec.parallelMax) add("fail", "too many modules", `${pk.series} in series × ${pk.parallel} in parallel; ${spec.model} allows ${spec.seriesMax} in series and ${spec.parallelMax} in parallel.`);
  else if (lead && pk.parallel > 2) add("warn", "lead-acid strings in parallel", `${pk.parallel} lead-acid strings in parallel share current unevenly; use larger cells (more Ah) and at most 2 strings.`);
  // 6: charge
  const cMax = lead ? 0.15 : 0.5;
  if (!lead && cRateCharge > 1) add("fail", "charge rate too high", `${f2(pw.chargeKw)} kW into ${f2(E)} kWh = ${f2(cRateCharge)}C; a full charge should take at least 1 hour (≤ 1C).`);
  else if (cRateCharge > cMax) add("warn", "high charge rate", `${f2(pw.chargeKw)} kW into ${f2(E)} kWh = ${f2(cRateCharge)}C (above ${cMax}C${lead ? " for lead-acid: about 0.1C is kind to the plates" : ""}).`);
  else add("ok", "charge rate", `Up to ${f2(pw.chargeKw)} kW = ${f2(cRateCharge)}C; full from empty in about ${f1((E * (socMax - socMin)) / Math.max(0.01, pw.chargeKw))} h of surplus sun.`);
  const shared = (port?.bmsComm ?? []).filter((c) => c !== "NONE" && spec.bmsComm.includes(c));
  const packChA = pk.parallel * spec.maxChargeA;
  if (port && port.maxChargeA > packChA + 1e-9 && !shared.length) add("warn", "set the charge current limit", `The inverter can push ${port.maxChargeA} A but the pack takes ${f1(packChA)} A and they share no BMS protocol: set the charge current limit manually to ${Math.floor(packChA)} A.`);
  // 7: discharge
  if (pw.dischargeKw < pCrit) add("fail", "discharge power below the critical load", `The battery path gives ${f2(pw.dischargeKw)} kW; the critical load is ${f2(pCrit)} kW.`);
  else if (pw.dischargeKw < 1.25 * pCrit) add("warn", "little discharge headroom", `${f2(pw.dischargeKw)} kW for a ${f2(pCrit)} kW critical load (under 25 % headroom for starting currents).`);
  else add("ok", "discharge power", `${f2(pw.dischargeKw)} kW available for a ${f2(pCrit)} kW critical load (${f2(cRateDischarge)}C).`);
  // 8: backup port
  const bk = inv.backup;
  if (grid) {
    if (!bk || bk.port === "none") add(bat.strategy === "BACKUP" ? "fail" : "warn", "no backup output", "The inverter has no backup (EPS / UPS) output, so the battery cannot keep loads running in a power cut.");
    else {
      const bkKw = bk.kw * pw.units;
      if (bkKw < pCrit) add("fail", "backup output too small", `Backup output ${bkKw} kW is below the ${f2(pCrit)} kW critical load.`);
      if (bk.peakKva !== undefined && bk.peakKva * pw.units < 2 * pCrit) add("warn", "small surge rating", `Surge ${bk.peakKva * pw.units} kVA is under twice the critical load: a fridge, pump or motor may not start on backup.`);
      if (bk.switchMs > 20) add("warn", "slow change-over", `${bk.switchMs} ms in a power cut: PCs and routers may reset; use a UPS-class unit (≤ 10 ms).`);
      else if (bkKw >= pCrit) add("ok", "backup output", `${bkKw} kW ${bk.port}, change-over ${bk.switchMs} ms.`);
    }
  }
  if (ctx.nInv > 1) add("warn", "several inverters", pw.units > 1 ? `${ctx.nInv} inverters share the bank in parallel mode (up to ${inv.parallelMax}); the figures add their battery and backup ratings.` : `${ctx.nInv} inverters, but ${inv.make} ${inv.model} is not listed for parallel use: the battery and backup figures are for one inverter. Each inverter may need its own bank.`);
  // 9: autonomy. BACKUP keeps a reserve for cuts: judged on the hours from it. SELF_USE / TOU cycle the battery daily,
  // so a cut may find it anywhere above the floor: judged on the hours from full, at most a warning. Off-grid: from full.
  const want = backup.hours;
  const fromReserve = grid && bat.strategy === "BACKUP";
  const noCuts = grid && !outageMask(backup).some(Boolean);
  const basis = fromReserve ? backupHoursGuaranteed : backupHoursFull;
  // a list of loads that run for different hours: judged on their energy, as the bank is sized
  const listed = !ctx.oldRatings && (backup.criticalLoads ?? []).some((l) => l.watts * l.qty * l.hours > 0);
  const have = basis * pCrit;
  let autoLevel: CheckLevel = listed ? (have < 0.5 * need ? "fail" : have < 0.985 * need ? "warn" : "ok") : basis < 0.5 * want ? "fail" : basis < want - 0.05 ? "warn" : "ok";
  if ((grid && !fromReserve) || noCuts) autoLevel = autoLevel === "fail" ? "warn" : autoLevel;
  const autoDetail = !grid
    ? `${f1(backupHoursFull)} h at ${f2(pCrit)} kW from a full battery down to ${pc(socMin)} (${f1(backupHoursEol)} h at end of warranty); ${f1(want)} h wanted.`
    : fromReserve
      ? `${f1(backupHoursGuaranteed)} h guaranteed at ${f2(pCrit)} kW from the ${pc(floor)} reserve (${f1(backupHoursFull)} h from full, ${f1(backupHoursEol)} h at end of warranty); ${f1(want)} h wanted.`
      : `${f1(backupHoursFull)} h at ${f2(pCrit)} kW from full (${f1(backupHoursEol)} h at end of warranty); ${bat.strategy === "TOU" ? "time-of-use" : "self-use"} cycles the battery daily, so a cut may find it as low as the ${pc(floor)} floor (${f1(backupHoursGuaranteed)} h); ${f1(want)} h wanted.`;
  add(autoLevel, autoLevel === "ok" ? "backup time" : "backup time short", `${autoDetail}${listed ? ` The listed loads, each for its own hours, need ${f2(need)} kWh; the battery gives ${f2(have)} kWh.` : ""}${noCuts ? " No power cuts entered." : ""}`);
  if (bat.strategy === "SELF_USE" && lead) add("warn", "daily cycling of lead-acid", "Self-use cycles the battery every day; tubular / VRLA batteries last much longer kept full for backup (BACKUP strategy).");
  // 11: BMS
  if (spec.chem === "LFP" && !spec.bms) add("fail", "lithium battery without a BMS", "An LFP battery must have its own battery management system.");
  else if (spec.chem === "LFP" && port && !shared.length) add("warn", "no common BMS protocol", `Battery talks ${spec.bmsComm.join(" / ") || "nothing"}, the inverter ${port.bmsComm.join(" / ") || "nothing"}: it will run on voltage only. Check the inverter's battery list or use a lead-acid / voltage profile.`);
  else if (shared.length) add("ok", "BMS communication", `${shared.join(" / ")} between the battery BMS and the inverter.`);
  // 12: temperature
  const tempC = bat.tempC ?? 30;
  if (tempC < spec.tempMinC || tempC > spec.tempMaxC) add("fail", "room temperature outside the battery's range", `${tempC} °C vs ${spec.tempMinC}–${spec.tempMaxC} °C.`);
  else if (tempC > 35) add("warn", "hot battery room", `${tempC} °C: battery life halves for every 10 °C of extra heat (PVsyst). Put it in the coolest indoor spot.`);
  // 13: lead-acid
  if (lead) add("ok", "ventilation", "Lead-acid batteries give off hydrogen when charging: a ventilated room, away from the inverter and the DB, no sparks nearby.");
  // 14: cable
  const cab = batteryCable({ dischargeKw: pw.dischargeKw, ...(ctx.oldRatings ? {} : { chargeKw: pw.chargeKw }), packVMin: pk.packVMin, packV: pk.packV, packVMax: pk.packVMax, etaInv: e.inv, runM: bat.runM, mm2: bat.mm2, bus: spec.bus });
  if (cab.breakerA > cab.ampacityA) add("fail", "battery cable too thin", `${cab.cable.mm2} mm² carries ${cab.ampacityA} A — less than the ${cab.breakerA} A breaker (design ${f1(cab.designA)} A). Use ${cab.autoMm2} mm² or more.`);
  else if (cab.cable.dropPct > BAT_DROP_MAX) add("warn", "battery cable voltage drop", `${f2(cab.cable.dropPct)} % over ${bat.runM} m of ${cab.cable.mm2} mm² (limit 1 %): put the battery closer or use a thicker cable.`);
  else add("ok", "battery cable", `${cab.cable.mm2} mm² Cu, ${cab.breakerA} A breaker for ${f1(cab.designA)} A design current; drop ${f2(cab.cable.dropPct)} % over ${bat.runM} m.`);
  // 16: export limit
  if (d.exportLimitKw != null && grid && !inv.exportLimit && !pcuNoExport) add("fail", "export limit not supported", `An export limit of ${d.exportLimitKw} kW is set, but the inverter cannot hold export to a limit (zero-export / CT meter).`);
  // 15: metering
  if (ctx.systemType === "HYBRID" && !pcuNoExport) add("ok", "net metering", "The battery adds backup in power cuts; under annual net metering it adds little bill saving (exported units already count in full).");

  // load and simulation
  const lsrc = resolveMonthlyUnits({ design: d.load?.monthlyUnits, survey: ctx.surveyUnits, finance: ctx.financeUnits, pvAnnualKwh: ctx.pvAnnualKwh });
  const load = resolveLoad(d, null);
  const days = ctx.days ?? DAYS_IN_MONTH;
  const lp: LoadProfile = loadProfile({ monthlyUnits: lsrc.units, shape: load.shape, seasonal: load.seasonal }, days);
  if (lsrc.source === "pv-equal") add("warn", "consumption unknown", `No monthly units from the design, the survey or the savings inputs: the simulation assumes the site uses as much as the PV makes (${Math.round(lsrc.units)} units a month). Enter the real figure for meaningful self-use and solar-fraction numbers.`);
  const params: StorageParams = {
    enomKwh: E, socMax, socMin, floor, strategy: bat.strategy, chargeKw: pw.chargeKw, dischargeKw: pw.dischargeKw, eff: e,
    selfDischargePctMonth: spec.selfDischargePctMonth,
    gridChargeToFloor: grid && (bat.gridChargeToReserve ?? bat.strategy === "BACKUP") && !!port?.gridCharge,
    touWindow: bat.touWindow ?? [18, 23], grid,
    exportAllowed: grid && !pcuNoExport && !(d.exportLimitKw === 0), exportLimitKw: d.exportLimitKw ?? null,
    criticalKw: pCrit,
    outage: grid ? outageMask(backup) : new Array<boolean>(SLOTS).fill(false),
  };
  // cut hours longer than the chosen time of day: modelled in full, running on past the window (never silently cut short)
  const fit = grid ? outageFit(backup) : null;
  const fitNote = fit && !fit.fits ? `Power cuts: ${f1(fit.hours)} h a day do not fit in the chosen time of day (${f1(fit.windowHours)} h); they are modelled in full and run on past it (${outageText(params.outage)}).` : null;
  if (fitNote) add("warn", "power cuts longer than their time of day", `${fitNote} Check the cut times with the customer.`);
  let sim: StorageSim | null = null;
  if (ctx.profile?.length && ctx.dcKwp > 0) {
    const pv = pvSlots(ctx.profile, ctx.dcKwp, inv.acKw * ctx.nInv);
    sim = simulateStorage({ pv, load: lp.months.map((m) => m.slots), days, params, notes: [loadNote(lsrc.source, lsrc.units, load), ...(fitNote ? [fitNote] : [])] });
    // 10: winter refill
    const dec = 11;
    const surplus = pv[dec].reduce((s, x, t) => s + Math.max(0, x - (lp.months[dec].slots[t] ?? 0)), 0) * e.ch * e.bc;
    const room = E * (socMax - floor);
    const low = sim.lowSun?.find((x) => x.month === 12)?.refillPct;
    if (room > 0 && surplus < room) add("warn", "slow refill in winter", `On an average December day the PV surplus refills about ${f1(surplus)} kWh of the ${f1(room)} kWh above the ${!grid ? "lowest charge" : bat.strategy === "BACKUP" ? "reserve" : "floor"}; ${!grid ? "add PV or cut the winter load" : params.gridChargeToFloor ? "the grid top-up keeps the reserve charged" : "turn on grid charging to the reserve or add PV"}.`);
    else add("ok", "refills from solar", `An average December day leaves ${f1(surplus)} kWh of PV surplus for ${f1(room)} kWh of room${low !== undefined ? `; on a dull day (40 % sun) solar alone refills ${Math.round(low)} %` : ""}.`);
    if (!grid) {
      const share = sim.annual.loadKwh > 0 ? (sim.annual.unservedKwh / sim.annual.loadKwh) * 100 : 0;
      add(share > 10 ? "fail" : share > 1 ? "warn" : "ok", share > 1 ? "load not met off-grid" : "off-grid supply", `${f1(share)} % of the year's load (${Math.round(sim.annual.unservedKwh)} kWh) cannot be served by PV and battery${share > 1 ? ": add PV or battery, or cut the load" : ""}.`);
    } else if (pcuNoExport) {
      const lost = sim.annual.pvKwh > 0 ? (sim.annual.unusedKwh / sim.annual.pvKwh) * 100 : 0;
      add(lost > 10 ? "warn" : "ok", "PCU does not export", `A solar PCU feeds the house and the battery but not the grid: ${Math.round(sim.annual.unusedKwh)} kWh a year (${f1(lost)} % of the PV) is lost once the battery is full. A hybrid inverter with net metering exports it.`);
    }
    if (grid && sim.annual.outageNeedKwh > 0 && sim.annual.outageServedPct < 99.5) add("warn", "critical load not fully carried in cuts", `${f1(sim.annual.outageServedPct)} % of the critical load in the typical cuts is served (${Math.round(sim.annual.unservedKwh)} kWh a year short).`);
  } else add("ok", "simulation needs the energy estimate", "Run the energy estimate to see the battery's day, self-use and solar fraction.");

  // life
  const efc = sim?.annual.efcPerYear ?? 0;
  const life = batteryLife({ calendarYears: spec.calendarYears, calendarRefC: spec.calendarRefC, cycles: spec.cycles, cyclesAtDodPct: spec.cyclesAtDodPct, tempC, efcPerYear: efc });
  add("ok", "life", `About ${f1(life.years)} years (${life.limitedBy === "calendar" ? `calendar life ${spec.calendarYears} y at ${spec.calendarRefC} °C → ${f1(life.calendarYears)} y at ${tempC} °C` : `${spec.cycles} cycles at ${spec.cyclesAtDodPct} % ÷ ${f1(efc)} full cycles a year`}); replace around year ${Math.max(1, Math.floor(life.years))}.`);

  // backup side, protection, BOM
  const eps = epsSide(inv, { units: pw.units, runM: backup.epsRunM ?? 5, grid, old: ctx.oldRatings });
  if (eps && !ctx.oldRatings) {
    if (eps.ampacityA < eps.mcbA) add("fail", "backup cable too thin", `Even ${eps.cable.mm2} mm² Cu flexible cable carries only about ${eps.ampacityA} A — less than the ${eps.mcbA} A ${eps.kind} the ${f1(eps.kw)} kW backup output needs. Use parallel cables sized by an engineer.`);
    if (eps.cable.dropPct > EPS_DROP_MAX) add("warn", "backup cable voltage drop", `${f2(eps.cable.dropPct)} % over ${eps.cable.lengthM} m even with ${eps.cable.mm2} mm² (limit ${EPS_DROP_MAX} %): put the backup DB closer.`);
  }
  const cables: CableSize[] = [cab.cable, ...(eps ? [eps.cable] : [])];
  const protection: BatteryEval["protection"] = {
    batteryBreaker: cab.breaker,
    ...(eps ? { backupMcb: eps.mcb, backupRccb: eps.rccb, ...(eps.changeover ? { changeover: eps.changeover } : {}) } : {}),
  };
  const bom: BomLine[] = [
    { item: "Battery", spec: `${spec.make} ${spec.model} · ${spec.nomV} V ${spec.ah} Ah · ${spec.kwh} kWh ${BATTERY_CHEM_LABEL[spec.chem]}${pk.count > 1 ? ` (${pk.series} in series × ${pk.parallel} in parallel = ${f2(E)} kWh)` : ""}`, qty: pk.count, unit: "nos" },
    { item: "Battery rack / cabinet", spec: lead ? "Acid-resistant stand, ventilated room" : "Rack or wall cabinet for the modules", qty: 1, unit: "set" },
    { item: "Battery DC cable", spec: `2 × 1C × ${cab.cable.mm2} mm² Cu flexible, red / black, crimped lugs`, qty: Math.ceil(2 * bat.runM * 1.1), unit: "m (approx.)" },
    { item: "Battery DC breaker / fuse", spec: cab.breaker, qty: 1, unit: "nos" },
    ...(spec.bms && spec.bmsComm.some((c) => c !== "NONE") ? [{ item: "BMS communication cable", spec: `${(shared.length ? shared : spec.bmsComm.filter((c) => c !== "NONE")).join(" / ")} (RJ45), battery BMS ↔ inverter`, qty: 1, unit: "nos" }] : []),
    ...(eps ? [
      { item: "Backup (EPS) DB", spec: `${eps.kind} ${eps.mcbA} A + RCCB 30 mA (ratings in Protection)`, qty: 1, unit: "set" },
      ...(eps.changeover ? [{ item: "Bypass changeover switch", spec: eps.changeover.split(" — ")[0], qty: 1, unit: "nos" }] : []),
      { item: "Backup AC cable", spec: eps.cable.spec.split(",")[0], qty: Math.ceil((backup.epsRunM ?? 5) * 1.1), unit: "m (approx.)" },
    ] : []),
  ];

  const usableKwh = E * (socMax - socMin);
  const clearDay = ctx.profileClear?.length ? Math.max(...ctx.profileClear.map((row) => row.reduce((s, x) => s + Math.min(x * ctx.dcKwp, inv.acKw * ctx.nInv) * SLOT_H, 0))) : null;
  const result: BatteryResult = {
    nomKwh: E, usableKwh, packV: pk.packV, packVMin: pk.packVMin, packVMax: pk.packVMax,
    reservePct: r1(floor * 100),
    ...(userReserve !== null && bat.strategy === "BACKUP" ? { reserveFrom: "hand" as const } : userReserve === null && computed > cap && bat.strategy === "BACKUP" ? { reserveFrom: "cap" as const } : {}),
    backupHoursGuaranteed, backupHoursFull, backupHoursEol,
    sizing: { needKwh: need, formula: sizing.formula, recommendedSeries: sizing.series, recommendedParallel: sizing.parallel },
    cRateCharge, cRateDischarge, chargeKw: pw.chargeKw, dischargeKw: pw.dischargeKw,
    dcDesignA: cab.designA, cable: cab.cable, breaker: cab.breaker,
    checks: checks.slice(),
    sim,
    storageLosses: sim ? storageLosses(sim) : [],
    life,
    strategy: bat.strategy,
    socMaxPct: r1(socMax * 100), socMinPct: r1(socMin * 100),
    eff: { chargerPct: r1(e.ch * 100), batteryRoundTripPct: r1(e.bc * e.bd * 100), inverterPct: r1(e.inv * 100), acToAcPct: r1(e.ch * e.bc * e.bd * e.inv * 100) },
    backup: { criticalKw: pCrit, hours: want, needKwh: need, cuts: grid ? outageText(params.outage) : "off-grid" },
    load: { monthlyUnits: Math.round(lsrc.units), source: lsrc.source, annualKwh: Math.round(lp.annualKwh), peakKw: r2(lp.peakKw), avgKw: r2(lp.avgKw) },
    info: {
      pvKwp: ctx.dcKwp, clearDayPvKwh: clearDay !== null ? r1(clearDay) : null, maxUserKw: r2(lp.peakKw), avgUserKw: r2(lp.avgKw),
      chargeHoursFullSun: pw.chargeKw > 0 ? r1(usableKwh / pw.chargeKw) : null,
      dischargeHoursAvgLoad: lp.avgKw > 0 ? r1((usableKwh * outK) / lp.avgKw) : null,
      dischargeHoursCritical: r1((usableKwh * outBk) / pCrit),
    },
    cableOptions: { auto: cab.autoMm2, options: cab.options },
    grid, exportAllowed: params.exportAllowed,
    ...(kRate < 1 ? { rateK: kRate } : {}),
    ...(eps ? { eps: { kw: eps.kw, mcbA: eps.mcbA, ...(eps.kind === "MCB" ? {} : { dev: eps.kind }), cable: eps.cable } } : {}),
  };
  return { result, checks, cables, protection, bom, earthing: ["Battery rack / enclosure (battery negative left floating unless the maker requires otherwise)"] };
}

function loadNote(src: MonthlyUnitsSource, units: number, l: DesignLoad) {
  const from = src === "design" ? "the design" : src === "survey" ? "the site survey" : src === "finance" ? "the savings inputs" : "the PV's own output (consumption unknown)";
  return `Load: ${Math.round(units)} units a month from ${from}, ${l.shape === "COMMERCIAL" ? "shop / office day shape (9–18 h)" : "home shape with an evening peak"}${l.seasonal ? ", more in summer (fans, AC)" : ""}.`;
}
