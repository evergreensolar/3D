// What the site survey says about the site's electricity, read from SurveyRequest.payload (pure, tested):
// supply phase and sanctioned load, the system type the customer wants, monthly units, and the backup block
// (power cuts, critical loads). Old payloads without the newer fields still read; unknown values are null.
import type { Supply } from "./calc";
import type { CriticalLoad, CutTime, DesignBackup, DesignLoad, SiteBackup, SystemType } from "./types";

/** The site's supply plus what the survey says about the system wanted (lib/engineering/store.ts projectSupply). */
export interface ProjectSupply extends Supply {
  systemType: SystemType | null;
  monthlyUnits: number | null;
  backup: SiteBackup | null;
}

const SYSTEM_TYPES: readonly SystemType[] = ["ON_GRID", "HYBRID", "OFF_GRID"];
const CUT_TIMES: readonly CutTime[] = ["MORNING", "DAY", "EVENING", "NIGHT"];
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
/** A finite number in [min, max], else null. */
const num = (v: unknown, min: number, max: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null);
const pos = (v: unknown, max: number) => { const x = num(v, 0, max); return x !== null && x > 0 ? x : null; };
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const text = (v: unknown, max = 300): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** The survey's backup block (`payload.backup`), cleaned; null when the survey has none. */
export function siteBackupFrom(v: unknown): SiteBackup | null {
  const b = obj(v);
  if (!b) return null;
  const loads: CriticalLoad[] = Array.isArray(b.criticalLoads)
    ? b.criticalLoads.map(obj).filter((x): x is Obj => !!x).map((x) => ({
      what: text(x.what, 60) ?? "", watts: pos(x.watts, 50000) ?? 0,
      qty: Math.round(num(x.qty, 1, 100) ?? 1), hours: num(x.hours, 0, 24) ?? 0,
    })).filter((x) => x.what && x.watts > 0).slice(0, 40)
    : [];
  const out: SiteBackup = {
    cutsPerDay: num(b.cutsPerDay, 0, 24),
    cutHoursPerDay: num(b.cutHoursPerDay, 0, 24),
    cutTimes: Array.isArray(b.cutTimes) ? [...new Set(b.cutTimes.filter((t): t is CutTime => CUT_TIMES.includes(t as CutTime)))] : [],
    backupHoursWanted: num(b.backupHoursWanted, 0, 72),
    criticalLoadW: pos(b.criticalLoadW, 500_000),
    criticalLoads: loads,
    existingInverterBattery: bool(b.existingInverterBattery),
    existingDg: bool(b.existingDg),
    batteryLocation: text(b.batteryLocation),
    batteryToInverterM: pos(b.batteryToInverterM, 500),
  };
  const known = Object.values(out).some((x) => (Array.isArray(x) ? x.length > 0 : x !== null));
  return known ? out : null;
}

/** Reads a survey payload (ERP API 1 body as stored). Null when it says nothing about the supply or the system. */
export function supplyFromPayload(payload: unknown): ProjectSupply | null {
  const p = obj(payload);
  if (!p) return null;
  const e = obj(p.electrical);
  const sys = obj(p.system);
  const phase = e?.connectionPhase === "SINGLE" ? 1 : e?.connectionPhase === "THREE" ? 3 : null;
  const sanctionedKw = pos(e?.sanctionedLoadKw, 10000);
  const t = sys?.type;
  const systemType = SYSTEM_TYPES.includes(t as SystemType) ? (t as SystemType) : null;
  const monthlyUnits = pos(e?.averageMonthlyUnitsKwh, 1_000_000);
  const backup = siteBackupFrom(p.backup);
  if (!phase && !sanctionedKw && !systemType && !monthlyUnits && !backup) return null;
  return { phase, sanctionedKw, discom: text(e?.discom, 120), systemType, monthlyUnits, backup };
}

/** Critical load (kW) the survey asks for: the stated total, else the list of loads; null when unknown. */
export function criticalKwFrom(b: SiteBackup | null): number | null {
  if (!b) return null;
  if (b.criticalLoadW) return b.criticalLoadW / 1000;
  const w = b.criticalLoads.reduce((s, l) => s + l.watts * l.qty, 0);
  return w > 0 ? w / 1000 : null;
}

/**
 * Starting backup need for a new hybrid design, from the survey where it says so, else the portal defaults:
 * 1 kW of critical load (fans, lights, router, fridge) for 4 h; one 1.5 h cut a day in the evening; 5 m to the backup DB.
 */
export function defaultBackup(b: SiteBackup | null): DesignBackup {
  const crit = criticalKwFrom(b);
  const loadHours = b?.criticalLoads.length ? Math.max(...b.criticalLoads.map((l) => l.hours)) : 0;
  const hours = b?.backupHoursWanted && b.backupHoursWanted > 0 ? b.backupHoursWanted : loadHours > 0 ? loadHours : 4;
  return {
    // a router alone (15 W) is still saved as the smallest backup the design accepts (0.05 kW)
    criticalKw: Math.min(500, Math.max(0.05, Math.round((crit ?? 1) * 100) / 100)),
    hours: Math.min(72, Math.max(0.25, hours)),
    ...(b?.criticalLoads.length ? { criticalLoads: b.criticalLoads } : {}),
    epsRunM: 5,
    cutsPerDay: b?.cutsPerDay ?? 1,
    cutHoursPerDay: b?.cutHoursPerDay ?? 1.5,
    cutTimes: b?.cutTimes.length ? b.cutTimes : ["EVENING"],
  };
}

/** Starting load for the battery simulation: the survey's monthly units (null = unknown), home shape, seasonal. */
export function defaultLoad(s: Pick<ProjectSupply, "monthlyUnits"> | null): DesignLoad {
  return { monthlyUnits: s?.monthlyUnits ?? null, shape: "RESIDENTIAL", seasonal: true };
}
