// Battery dispatch on typical days (12 months × 48 half-hours), following the PVsyst self-consumption / weak-grid
// storage logic (manual ch. 8, §5.5 and §8.2):
//   1. PV → load; 2. surplus → charger → battery (up to SOC max and the charge power); 3. the rest → grid (when export
//   is allowed), otherwise lost; 4. deficit → battery → inverter (down to the floor and the discharge power);
//   5. the rest from the grid; 6. the battery never feeds the grid.
// In a power cut only the critical load is served (the rest is shed) and the battery may go down to its absolute
// minimum; with the grid up it stops at the floor of its strategy (BACKUP: the reserve kept for cuts). OFF_GRID: no
// grid at all — the whole load is served by PV + battery, what is left is reported as unserved.
// Each month's typical day is repeated until the state of charge settles (same at the end of the day as at the start),
// so the year's ΔSOC is ≈ 0 by construction (still reported). Typical days, not 8760 h: runs of cloudy days and random
// outages are not simulated. Aging uses the PVsyst "+10 °C halves the static life" rule. Pure / isomorphic.
import type { BatteryStrategy, CutTime, StorageFlows, StorageMonth, StorageSim } from "@/lib/engineering/types";
import { DAYS_IN_MONTH, SLOT_H, SLOTS } from "./loadprofile";

export { SLOTS, SLOT_H };

/** Efficiencies of the storage path (fractions). */
export interface StorageEff {
  /** PV surplus (AC) → battery terminals: charger. */
  ch: number;
  /** Battery in / out (√ of the battery's own DC round trip). */
  bc: number;
  bd: number;
  /** Battery → AC: battery inverter. */
  inv: number;
}

export interface StorageParams {
  /** Nominal energy of the bank (kWh). */
  enomKwh: number;
  /** State-of-charge limits (fractions): charging stops at socMax; a power cut may go down to socMin. */
  socMax: number;
  socMin: number;
  /** Lowest charge with the grid up: BACKUP = the reserve; SELF_USE / TOU = the normal-use floor. */
  floor: number;
  strategy: BatteryStrategy;
  /** Max charge / discharge power (kW, AC side). */
  chargeKw: number;
  dischargeKw: number;
  eff: StorageEff;
  selfDischargePctMonth: number;
  /** Top the battery up from the grid to the floor. */
  gridChargeToFloor: boolean;
  /** TOU discharge window (hours). */
  touWindow: [number, number];
  /** Grid present at all (false = off-grid). */
  grid: boolean;
  /** PV surplus may be exported; limit in kW (null = none). */
  exportAllowed: boolean;
  exportLimitKw: number | null;
  /** Load the backup port keeps on in a power cut (kW). */
  criticalKw: number;
  /** Half-hours of the typical day with the grid down (48 flags, from 00:00). */
  outage: boolean[];
  /** Start of each day's search for the steady state (fraction); default 0.5. */
  startSoc?: number;
}

export interface StorageInput {
  /** PV AC energy (kWh) in each half-hour of a typical day, [month][48]. */
  pv: number[][];
  /** Load (kWh) in each half-hour of a typical day, [month][48]. */
  load: number[][];
  days?: number[];
  params: StorageParams;
  /** Extra lines for the assumptions list. */
  notes?: string[];
}

export const MAX_PASSES = 15;
const STEADY = 0.001; // 0.1 % of SOC

// ---------------------------------------------------------------- outages

/** Clock windows of the survey's cut times (hours; NIGHT wraps midnight). */
export const CUT_WINDOWS: Record<CutTime, [number, number]> = { MORNING: [6, 10], DAY: [10, 16], EVENING: [17, 22], NIGHT: [22, 30] };

type OutageIn = { cutHoursPerDay?: number | null; cutsPerDay?: number | null; cutTimes?: CutTime[] | null };

/**
 * Power-cut half-hours of a typical day: the day's cut hours shared evenly between the chosen windows, each part centred
 * in its window (default: 1.5 h in the evening → 18:30–20:00). No cuts when hours or cuts per day are 0. A part longer
 * than its window runs on past both ends of it (centred), and parts that overlap are grown at their ends, so the day
 * always has the full cut hours (up to 24); `outageFit` says whether the cuts stayed inside the chosen windows.
 */
export function outageMask(o: OutageIn): boolean[] {
  const mask = new Array<boolean>(SLOTS).fill(false);
  const hours = o.cutHoursPerDay ?? 0;
  if (!(hours > 0) || o.cutsPerDay === 0) return mask;
  const wins = (o.cutTimes?.length ? [...new Set(o.cutTimes)] : (["EVENING"] as CutTime[])).map((t) => CUT_WINDOWS[t]);
  const per = Math.min(24, hours) / wins.length;
  for (const [a, b] of wins) {
    const n = Math.min(SLOTS, Math.max(1, Math.round(per / SLOT_H)));
    const start = Math.floor(((a + b) / 2) / SLOT_H - n / 2);
    for (let k = 0; k < n; k++) mask[(((start + k) % SLOTS) + SLOTS) % SLOTS] = true;
  }
  // overlapping parts: grow the runs at their ends (after, then before) until the day has its cut hours
  const target = Math.min(SLOTS, Math.max(1, Math.round(Math.min(24, hours) / SLOT_H)));
  let count = mask.filter(Boolean).length;
  for (let fwd = true, guard = 0; count < target && guard < SLOTS; fwd = !fwd, guard++) {
    const grow = mask.map((on, s) => !on && (fwd ? mask[(s + SLOTS - 1) % SLOTS] : mask[(s + 1) % SLOTS]));
    for (let s = 0; s < SLOTS && count < target; s++) if (grow[s]) { mask[s] = true; count++; }
  }
  return mask;
}

/** Do the cut hours fit inside the chosen windows (true), or did outageMask run them past a window's ends (false)? */
export function outageFit(o: OutageIn): { fits: boolean; hours: number; windowHours: number } {
  const wins = (o.cutTimes?.length ? [...new Set(o.cutTimes)] : (["EVENING"] as CutTime[])).map((t) => CUT_WINDOWS[t]);
  const mask = outageMask(o);
  const inside = mask.every((on, s) => !on || wins.some((w) => inWindow((s * SLOT_H) % 24, [w[0], w[1] % 24])));
  return { fits: inside, hours: mask.filter(Boolean).length * SLOT_H, windowHours: wins.reduce((t, [a, b]) => t + (b - a), 0) };
}

/** Is hour h (0–24) inside the window [a, b) (which may wrap midnight)? */
export const inWindow = (h: number, [a, b]: [number, number]) => (a <= b ? h >= a && h < b : h >= a || h < b);

// ---------------------------------------------------------------- one day

interface DayFlows {
  pv: number; load: number; direct: number; chgPv: number; gch: number; out: number; exp: number; imp: number;
  unused: number; curtailed: number; unserved: number; shed: number; chLoss: number; batLoss: number; invLoss: number;
  dcOut: number; dcIn: number; needOut: number; servedOut: number; socStart: number; socEnd: number; soc: number[];
}

function runDay(pv: number[], load: number[], p: StorageParams, soc0: number): DayFlows {
  const E = p.enomKwh, e = p.eff, dt = SLOT_H;
  const f: DayFlows = { pv: 0, load: 0, direct: 0, chgPv: 0, gch: 0, out: 0, exp: 0, imp: 0, unused: 0, curtailed: 0, unserved: 0, shed: 0, chLoss: 0, batLoss: 0, invLoss: 0, dcOut: 0, dcIn: 0, needOut: 0, servedOut: 0, socStart: soc0, socEnd: soc0, soc: [] };
  let soc = soc0;
  const inK = e.ch * e.bc; // AC in → stored
  const outK = e.bd * e.inv; // stored → AC out
  const sd = p.selfDischargePctMonth / 100 / 1440; // 30 days × 48 half-hours
  for (let t = 0; t < SLOTS; t++) {
    const P = Math.max(0, pv[t] ?? 0), L = Math.max(0, load[t] ?? 0);
    const gridUp = p.grid && !p.outage[t];
    // in a cut the backup port carries the critical load only; off-grid everything is on the inverter
    const loadOn = gridUp || !p.grid ? L : Math.min(L, p.criticalKw * dt);
    const shed = L - loadOn;
    const direct = Math.min(P, loadOn);
    const surplus = P - direct, deficit = loadOn - direct;
    // 2. surplus → battery
    const room = E > 0 ? Math.max(0, (p.socMax - soc) * E) / inK : 0;
    const chg = Math.max(0, Math.min(surplus, p.chargeKw * dt, room));
    soc += E > 0 ? (chg * inK) / E : 0;
    // 3. the rest → grid, or lost
    const rest = surplus - chg;
    let exp = 0, unused = 0, curtailed = 0;
    if (gridUp && p.exportAllowed) {
      exp = p.exportLimitKw === null ? rest : Math.min(rest, Math.max(0, p.exportLimitKw) * dt);
      unused = rest - exp;
    } else if (gridUp) unused = rest; // zero export
    else curtailed = rest; // no grid: the inverter backs off (PVsyst §8.2)
    // 4. deficit → battery
    const floor = gridUp ? p.floor : p.socMin;
    const h = t * dt;
    const allow = !gridUp || p.strategy !== "TOU" || inWindow(h, p.touWindow);
    const avail = E > 0 ? Math.max(0, (soc - floor) * E) * outK : 0;
    const out = allow ? Math.max(0, Math.min(deficit, p.dischargeKw * dt, avail)) : 0;
    const removed = out / outK || 0;
    soc -= E > 0 ? removed / E : 0;
    // 5. the rest from the grid (or not served)
    const short = deficit - out;
    let imp = 0, unserved = 0;
    if (gridUp) imp = short; else unserved = short;
    // grid top-up to the floor (Indian hybrids keep the backup reserve charged)
    let gch = 0;
    if (gridUp && p.gridChargeToFloor && soc < floor && E > 0) {
      gch = Math.max(0, Math.min(p.chargeKw * dt - chg, ((floor - soc) * E) / inK));
      soc += (gch * inK) / E;
      imp += gch;
    }
    // self-discharge
    const sdl = E > 0 ? Math.min(Math.max(0, soc), sd) : 0;
    soc -= sdl;
    const dcIn = (chg + gch) * e.ch;
    f.pv += P; f.load += L; f.direct += direct; f.chgPv += chg; f.gch += gch; f.out += out; f.exp += exp; f.imp += imp;
    f.unused += unused; f.curtailed += curtailed; f.unserved += unserved; f.shed += shed;
    f.chLoss += (chg + gch) * (1 - e.ch);
    f.batLoss += dcIn * (1 - e.bc) + removed * (1 - e.bd) + sdl * E;
    f.invLoss += removed * e.bd - out;
    f.dcOut += removed * e.bd; f.dcIn += dcIn;
    if (!gridUp) { f.needOut += loadOn; f.servedOut += loadOn - unserved; }
    f.soc.push(soc);
  }
  f.socEnd = soc;
  return f;
}

// ---------------------------------------------------------------- the year

const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : 0);
const r2 = (x: number) => Math.round(x * 100) / 100;
const r1 = (x: number) => Math.round(x * 10) / 10;

function flowsOf(x: DayFlows, k: number, enom: number): StorageFlows {
  const solarIn = x.chgPv + x.gch > 0 ? x.chgPv / (x.chgPv + x.gch) : 1;
  const batSolar = x.out * solarIn;
  return {
    pvKwh: x.pv * k, loadKwh: x.load * k, directKwh: x.direct * k, batInAcKwh: x.chgPv * k, batOutKwh: x.out * k,
    exportKwh: x.exp * k, importKwh: x.imp * k, gridChargeKwh: x.gch * k, unusedKwh: x.unused * k, curtailedKwh: x.curtailed * k,
    unservedKwh: x.unserved * k, shedKwh: x.shed * k, chargerLossKwh: x.chLoss * k, batteryLossKwh: x.batLoss * k, invLossKwh: x.invLoss * k,
    dSocKwh: (x.socEnd - x.socStart) * enom * k, throughputKwh: x.dcOut * k,
    selfConsumptionPct: pct(x.direct + batSolar, x.pv), solarFractionPct: pct(x.direct + batSolar, x.load),
    outageNeedKwh: x.needOut * k, outageServedKwh: x.servedOut * k, outageServedPct: x.needOut > 0 ? pct(x.servedOut, x.needOut) : 100,
  };
}

/** Settles one month's typical day (repeat until the SOC at the end equals the start) and returns the last pass. */
export function steadyDay(pv: number[], load: number[], p: StorageParams): DayFlows & { passes: number } {
  const lo = Math.min(p.socMin, p.floor), hi = p.socMax;
  let soc = Math.min(hi, Math.max(lo, p.startSoc ?? 0.5));
  let day = runDay(pv, load, p, soc);
  let passes = 1;
  while (Math.abs(day.socEnd - day.socStart) >= STEADY && passes < MAX_PASSES) {
    soc = day.socEnd;
    day = runDay(pv, load, p, soc);
    passes++;
  }
  return { ...day, passes };
}

const SUM_KEYS = [
  "pvKwh", "loadKwh", "directKwh", "batInAcKwh", "batOutKwh", "exportKwh", "importKwh", "gridChargeKwh", "unusedKwh", "curtailedKwh",
  "unservedKwh", "shedKwh", "chargerLossKwh", "batteryLossKwh", "invLossKwh", "dSocKwh", "throughputKwh", "outageNeedKwh", "outageServedKwh",
] as const;

/** The year: 12 settled typical days × days in the month, with the no-battery baseline and the low-sun refill. */
export function simulateStorage(inp: StorageInput): StorageSim {
  const p = inp.params, E = p.enomKwh;
  const days = inp.days ?? DAYS_IN_MONTH;
  const months: StorageMonth[] = [];
  let baseDirect = 0, baseExport = 0, baseImport = 0, pvTot = 0, loadTot = 0;
  for (let m = 0; m < 12; m++) {
    const pv = inp.pv[m] ?? [], load = inp.load[m] ?? [];
    const d = days[m] ?? DAYS_IN_MONTH[m];
    const x = steadyDay(pv, load, p);
    const fl = flowsOf(x, d, E);
    months.push({
      ...fl, month: m + 1, days: d, efc: E > 0 ? fl.throughputKwh / E : 0,
      minSocPct: r1(Math.min(x.socStart, ...x.soc) * 100), maxSocPct: r1(Math.max(x.socStart, ...x.soc) * 100),
      socDay: x.soc.map((s) => r1(s * 100)),
    });
    // PVsyst §2.3 without a battery: E_user = min(PV, load), the rest exported (up to the limit) or imported
    for (let t = 0; t < SLOTS; t++) {
      const P = Math.max(0, pv[t] ?? 0), L = Math.max(0, load[t] ?? 0);
      const dir = Math.min(P, L), sur = P - dir;
      const exp = !p.grid || !p.exportAllowed ? 0 : p.exportLimitKw === null ? sur : Math.min(sur, Math.max(0, p.exportLimitKw) * SLOT_H);
      baseDirect += dir * d; baseExport += exp * d; baseImport += (L - dir) * d; pvTot += P * d; loadTot += L * d;
    }
  }
  const sum = Object.fromEntries(SUM_KEYS.map((k) => [k, months.reduce((s, mo) => s + mo[k], 0)])) as Record<(typeof SUM_KEYS)[number], number>;
  const solarIn = sum.batInAcKwh + sum.gridChargeKwh > 0 ? sum.batInAcKwh / (sum.batInAcKwh + sum.gridChargeKwh) : 1;
  const batSolar = sum.batOutKwh * solarIn;
  const annual: StorageSim["annual"] = {
    ...sum,
    selfConsumptionPct: pct(sum.directKwh + batSolar, sum.pvKwh), solarFractionPct: pct(sum.directKwh + batSolar, sum.loadKwh),
    outageServedPct: sum.outageNeedKwh > 0 ? pct(sum.outageServedKwh, sum.outageNeedKwh) : 100,
    efcPerYear: E > 0 ? sum.throughputKwh / E : 0,
  };
  const lowSun = [12, 7].map((mo) => ({ month: mo, refillPct: r1(lowSunRefill(inp.pv[mo - 1] ?? [], inp.load[mo - 1] ?? [], p)) }));
  const outageSlots = p.outage.map((o, i) => (o ? i : -1)).filter((i) => i >= 0);
  return {
    months, annual,
    noBattery: { directKwh: baseDirect, exportKwh: baseExport, importKwh: baseImport, selfConsumptionPct: pct(baseDirect, pvTot), solarFractionPct: pct(baseDirect, loadTot) },
    lowSun,
    outageSlots,
    socMaxPct: r1(p.socMax * 100), socMinPct: r1(p.socMin * 100), floorPct: r1(p.floor * 100),
    assumptions: [
      "PV input: the design's expected (P50) AC output on a typical day of each month, half hour by half hour; the 2 % unavailability is applied to the yearly energy only, not here.",
      "Typical days, not 8760 hours: runs of cloudy days and random power cuts are not simulated; each day is repeated until the battery's charge settles.",
      p.grid
        ? `Power cuts: ${outageText(p.outage)} every day; in a cut only the critical load (${r2(p.criticalKw)} kW) runs and PV left over once the battery is full is lost. PV that a hybrid keeps running in a cut is not added back to the generation figure (conservative).`
        : "Off-grid: no grid at all — the whole load runs on PV and the battery; load the system cannot meet is reported as unserved. No generator is modelled.",
      `Battery: charges only from PV surplus${p.gridChargeToFloor && p.grid ? ", topped up from the grid to its floor" : ""}; it never feeds the grid (PVsyst). Charger ${r1(p.eff.ch * 100)} %, battery ${r1(p.eff.bc * p.eff.bd * 100)} % round trip, battery inverter ${r1(p.eff.inv * 100)} %.`,
      ...(inp.notes ?? []),
    ],
  };
}

/** Clock text of the cut half-hours, e.g. "18:30–20:00" ("none" / "all day"). */
export function outageText(mask: boolean[]) {
  if (!mask.some(Boolean)) return "none";
  if (mask.every(Boolean)) return "all day";
  const hhmm = (s: number) => `${String(Math.floor((s % SLOTS) / 2)).padStart(2, "0")}:${s % 2 ? "30" : "00"}`;
  const parts: { s: number; text: string }[] = [];
  for (let s = 0; s < SLOTS; s++) {
    if (!mask[s] || mask[(s + SLOTS - 1) % SLOTS]) continue; // not the start of a run
    let n = 1;
    while (mask[(s + n) % SLOTS]) n++;
    parts.push({ s, text: `${hhmm(s)}–${hhmm(s + n)}` });
  }
  return parts.map((x) => x.text).join(", ");
}

/**
 * Low-sun day (PV × 0.4): starting at the floor with no grid top-up and no cut, how much of the window from the floor
 * to SOC max does solar alone put back (%)?
 */
export function lowSunRefill(pv: number[], load: number[], p: StorageParams, factor = 0.4): number {
  const span = p.socMax - p.floor;
  if (!(span > 0) || !(p.enomKwh > 0)) return 100;
  const q: StorageParams = { ...p, gridChargeToFloor: false, outage: p.outage.map(() => false), strategy: "BACKUP", floor: p.socMax };
  const day = runDay(pv.map((x) => x * factor), load, q, p.floor);
  return Math.max(0, Math.min(100, ((Math.max(...day.soc, p.floor) - p.floor) / span) * 100));
}

// ---------------------------------------------------------------- aging

export interface BatteryLife { calendarYears: number; cycleYears: number; years: number; efcPerYear: number; limitedBy: "calendar" | "cycles" }
export const LIFE_CAP_YEARS = 50;

/**
 * Battery life [ours, with the PVsyst +10 °C rule]: calendar life halves for every 10 °C above its reference;
 * cycle life = rated cycles × their depth (energy-throughput equivalent full cycles) ÷ cycles a year. Life is the
 * shorter of the two.
 */
export function batteryLife(o: { calendarYears: number; calendarRefC: number; cycles: number; cyclesAtDodPct: number; tempC: number; efcPerYear: number }): BatteryLife {
  const cal = o.calendarYears * Math.pow(2, -(o.tempC - o.calendarRefC) / 10);
  const efcRated = o.cycles * (o.cyclesAtDodPct / 100);
  const cyc = o.efcPerYear > 0 ? efcRated / o.efcPerYear : LIFE_CAP_YEARS;
  const calendarYears = r1(Math.min(LIFE_CAP_YEARS, cal)), cycleYears = r1(Math.min(LIFE_CAP_YEARS, cyc));
  return { calendarYears, cycleYears, years: Math.min(calendarYears, cycleYears), efcPerYear: r1(o.efcPerYear), limitedBy: cyc < cal ? "cycles" : "calendar" };
}
