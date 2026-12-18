// Site load shapes for the self-consumption / battery simulation (lib/energy/storage.ts) [ours, not PVsyst data]:
// a West Bengal home (evening peak) or a shop / office (9–18 h), a seasonal index (fans and AC in summer), and the
// monthly units the site uses. 12 typical days × 48 half-hours (00:00 … 23:30), kWh per half-hour.
// Pure / isomorphic.

export type LoadShape = "RESIDENTIAL" | "COMMERCIAL";

/** Hourly share of a day's use, home with an evening peak (WB); normalised to 1 below. */
export const RESIDENTIAL_24H = [
  0.038, 0.035, 0.033, 0.032, 0.032, 0.035, 0.040, 0.043, 0.043, 0.040, 0.035, 0.035,
  0.035, 0.035, 0.035, 0.033, 0.035, 0.045, 0.060, 0.062, 0.062, 0.058, 0.055, 0.044,
];
/** Hourly share of a day's use, shop / office open 9–18 h. */
export const COMMERCIAL_24H = [
  0.015, 0.015, 0.015, 0.015, 0.015, 0.015, 0.015, 0.015, 0.040, 0.080, 0.080, 0.080,
  0.080, 0.080, 0.080, 0.080, 0.080, 0.080, 0.050, 0.030, 0.010, 0.010, 0.010, 0.010,
];
/** Seasonal index Jan … Dec (fans and AC), mean 1. */
const SEASON_RAW = [0.80, 0.80, 0.95, 1.10, 1.20, 1.20, 1.15, 1.15, 1.10, 1.00, 0.85, 0.80];
export const SEASONAL_INDEX = SEASON_RAW.map((x) => x / (SEASON_RAW.reduce((s, v) => s + v, 0) / 12));

export const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export const SLOTS = 48;
export const SLOT_H = 0.5;
/** Instantaneous peak ÷ the busiest hour's average (diversity), for the "max user power" figure. */
export const PEAK_DIVERSITY = 2;

const norm = (a: number[]) => { const s = a.reduce((x, y) => x + y, 0); return a.map((x) => x / s); };

export interface LoadInput { monthlyUnits: number; shape: LoadShape; seasonal: boolean }
export interface LoadMonth { month: number; days: number; dailyKwh: number; /** kWh in each half-hour of a typical day (48). */ slots: number[] }
export interface LoadProfile {
  months: LoadMonth[];
  annualKwh: number;
  /** Highest instantaneous use (kW): busiest hour × diversity 2. */
  peakKw: number;
  /** Average use over the year (kW). */
  avgKw: number;
}

/**
 * Typical-day load for every month. Each month's daily use follows the seasonal index (when `seasonal`), scaled so
 * the year adds up to exactly 12 × monthlyUnits; each hour's share is split evenly over its two half-hours.
 */
export function loadProfile(l: LoadInput, days: number[] = DAYS_IN_MONTH): LoadProfile {
  const shape = norm(l.shape === "COMMERCIAL" ? COMMERCIAL_24H : RESIDENTIAL_24H);
  const idx = l.seasonal ? SEASONAL_INDEX : SEASONAL_INDEX.map(() => 1);
  const units = Math.max(0, l.monthlyUnits) * 12;
  const weight = idx.reduce((s, k, m) => s + k * (days[m] ?? DAYS_IN_MONTH[m]), 0);
  let peakHour = 0;
  const months: LoadMonth[] = idx.map((k, m) => {
    const d = days[m] ?? DAYS_IN_MONTH[m];
    const dailyKwh = weight > 0 ? (units * k) / weight : 0;
    const slots = Array.from({ length: SLOTS }, (_, s) => (dailyKwh * shape[Math.floor(s / 2)]) / 2);
    peakHour = Math.max(peakHour, dailyKwh * Math.max(...shape));
    return { month: m + 1, days: d, dailyKwh, slots };
  });
  const totalDays = months.reduce((s, m) => s + m.days, 0) || 365;
  return { months, annualKwh: units, peakKw: peakHour * PEAK_DIVERSITY, avgKw: units / (totalDays * 24) };
}

export type MonthlyUnitsSource = "design" | "survey" | "finance" | "pv-equal";

/**
 * Monthly units for the simulation, first known of: the design's load → the survey's average monthly units → the
 * project's finance inputs → equal to the PV's own yearly output ÷ 12 (consumption unknown: flagged by the caller).
 */
export function resolveMonthlyUnits(o: { design?: number | null; survey?: number | null; finance?: number | null; pvAnnualKwh?: number | null }): { units: number; source: MonthlyUnitsSource } {
  const ok = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;
  if (ok(o.design)) return { units: o.design, source: "design" };
  if (ok(o.survey)) return { units: o.survey, source: "survey" };
  if (ok(o.finance)) return { units: o.finance, source: "finance" };
  return { units: ok(o.pvAnnualKwh) ? o.pvAnnualKwh / 12 : 0, source: "pv-equal" };
}
