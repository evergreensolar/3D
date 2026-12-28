// PVsyst-style loss chain: the pure helpers shared by the base estimate (lib/energy/model.ts) and the
// electrical design (lib/engineering/*). Everything here is a plain function of numbers, so the base and the
// design side evaluate the same physics with the same constants and never re-derive them.
//
//  • IAM: PVsyst's default "Fresnel, AR coating" profile; sky diffuse and ground reflection at the
//    Brandemuehl equivalent angles of incidence.
//  • Irradiance level: typical crystalline-silicon low-light efficiency.
//  • Temperature: PVsyst thermal balance Tc = Ta + α·G·(1 − η)/(Uc + Uv·wind), Uc by mounting height,
//    with the air temperature following the day (cool morning, warmest about 2 PM).
//  • Ohmic losses: an STC loss fraction that scales with I², so the yearly loss is about half of it.
//  • Inverter: a generic efficiency curve (Euro 97.25 %) and clipping at the inverter's AC rating.
//  • Weather mixture: each month is a mix of clear days and cloudy days (0.3 × clear) holding the month's
//    energy, so heat, clipping and inverter part-load are not flattened by an "average day".
//  • P50 / Pxx (with the PR of each) from combined yearly uncertainties; ageing over 25 years.
// Isomorphic (no three.js / DOM). Must not import lib/energy/model.ts at runtime (model.ts imports this).
import { FLUSH_MAX_M } from "@/lib/engineering/bifacial";

export { FLUSH_MAX_M };


// ---------------------------------------------------------------- the chain's vocabulary

/** Steps of the PVsyst loss diagram, in diagram order. Base and design chains use the same keys. */
export const LOSS_ORDER = [
  "globHor", "globInc", "farShade", "nearShade", "iam", "soiling", "bifacial", "globEff",
  "irrLevel", "temperature", "spectral", "shadeElec", "quality", "lid", "mismatch", "mismatchStrings", "dcOhmic", "eArray",
  "invEff", "invClip", "invVoltage", "invThreshold", "invNight", "acOhmic", "unavailability", "eGrid",
] as const;
export type LossKey = (typeof LOSS_ORDER)[number];

/**
 * One row of the loss diagram.
 *  • kind "level": a balance point (GlobHor, GlobInc, GlobEff, EArray, E_Grid); `pct` is the signed change
 *    against the previous level row (for GlobInc: the transposition gain, + when the tilt gains).
 *  • kind "loss": `pct` is the loss in % of the previous row's value (positive = loss; a negative value is a gain,
 *    e.g. a positive-sorted module's quality).
 *  • kind "gain": `pct` is the gain in % (positive = more energy), e.g. the bifacial rear side.
 * `value` is the running value after the row: kWh/m² up to GlobEff, kWh/kWp (per year) from the irradiance-level
 * row on (1 kWp ↔ 1 kW/m² at STC, so GlobEff in kWh/m² equals the array's nominal kWh/kWp).
 */
export interface LossStep {
  key: LossKey;
  label: string;
  kind: "level" | "loss" | "gain";
  pct: number;
  value: number;
  unit: "kWh/m2" | "kWh/kWp";
  source: "pvsyst" | "model" | "ray-traced" | "pan" | "ond" | "design";
  note?: string;
}

/** Multiplier a row applies to the running value (1 for a level row). */
export function chainFactor(s: Pick<LossStep, "kind" | "pct">) {
  return s.kind === "loss" ? 1 - s.pct / 100 : s.kind === "gain" ? 1 + s.pct / 100 : 1;
}

export const STEP_LABEL: Record<LossKey, string> = {
  globHor: "Global horizontal irradiation",
  globInc: "Global incident in collector plane",
  farShade: "Far shading / horizon",
  nearShade: "Near shading: irradiance loss",
  iam: "IAM factor on global (reflection at the glass)",
  soiling: "Soiling loss factor (dust)",
  bifacial: "Bifacial rear-side gain",
  globEff: "Effective irradiation on collectors",
  irrLevel: "PV loss due to irradiance level",
  temperature: "PV loss due to temperature",
  spectral: "Spectral correction",
  shadeElec: "Shade: electrical loss in the string",
  quality: "Module quality loss",
  lid: "LID: light induced degradation",
  mismatch: "Module array mismatch loss",
  mismatchStrings: "Mismatch between strings / orientations",
  dcOhmic: "Ohmic wiring loss (DC)",
  eArray: "Array virtual energy at MPP",
  invEff: "Inverter loss during operation (efficiency)",
  invClip: "Inverter loss over nominal inverter power (clipping)",
  invVoltage: "Inverter loss due to voltage window / start-up",
  invThreshold: "Inverter loss due to power threshold",
  invNight: "Night consumption",
  acOhmic: "AC ohmic loss",
  unavailability: "System unavailability",
  eGrid: "Energy injected into grid",
};

/**
 * Rows from the running values after each step (a value for every step, in diagram order). Steps whose value is
 * undefined are left out. The level/loss/gain kind comes from the key (a loss that comes out negative stays a
 * "loss" row with a negative pct).
 */
export function chainFromValues(
  values: Partial<Record<LossKey, number>>,
  meta: Partial<Record<LossKey, { source?: LossStep["source"]; note?: string; label?: string }>> = {},
): LossStep[] {
  const LEVELS = new Set<LossKey>(["globHor", "globInc", "globEff", "eArray", "eGrid"]);
  const GAINS = new Set<LossKey>(["bifacial"]);
  const out: LossStep[] = [];
  let prev: number | null = null, prevLevel: number | null = null;
  let energy = false;
  for (const key of LOSS_ORDER) {
    const v = values[key];
    if (v === undefined || !Number.isFinite(v)) continue;
    if (key === "irrLevel") energy = true;
    const kind: LossStep["kind"] = LEVELS.has(key) ? "level" : GAINS.has(key) ? "gain" : "loss";
    let pct = 0;
    if (kind === "level") pct = prevLevel && prevLevel > 0 ? (v / prevLevel - 1) * 100 : 0;
    else if (prev && prev > 0) pct = kind === "gain" ? (v / prev - 1) * 100 : (1 - v / prev) * 100;
    const m = meta[key] ?? {};
    out.push({
      key, label: m.label ?? STEP_LABEL[key], kind, pct: Math.round(pct * 100) / 100, value: Math.round(v * 10) / 10,
      unit: energy || key === "eArray" || key === "eGrid" ? "kWh/kWp" : "kWh/m2", source: m.source ?? "model", ...(m.note ? { note: m.note } : {}),
    });
    prev = v;
    if (kind === "level") prevLevel = v;
  }
  return out;
}

// ---------------------------------------------------------------- IAM

/** PVsyst default IAM, "Fresnel, AR coating" (glass n = 1.526, AR n = 1.290): [angle of incidence °, transmission]. */
export const FRESNEL_AR: [number, number][] = [[0, 1], [30, 0.999], [50, 0.987], [60, 0.963], [70, 0.892], [75, 0.814], [80, 0.68], [85, 0.44], [90, 0]];

/** Linear interpolation in a sorted [x, y] table, held flat outside it. */
export function interp(pts: [number, number][], x: number) {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) return pts[i - 1][1] + ((pts[i][1] - pts[i - 1][1]) * (x - pts[i - 1][0])) / (pts[i][0] - pts[i - 1][0]);
  return pts[pts.length - 1][1];
}

/** Fraction of light through the glass at an angle of incidence (°), from an IAM profile (PVsyst Fresnel AR by default). */
export function iam(deg: number, table: [number, number][] = FRESNEL_AR) {
  if (!(deg < 90)) return 0;
  return Math.max(0, Math.min(1, interp(table, Math.max(0, deg))));
}

/** Brandemuehl & Beckman equivalent angles of incidence (°) for isotropic sky diffuse and ground-reflected light on a tilt β (°). */
export function brandemuehlAngles(tiltDeg: number) {
  const b = Math.max(0, Math.min(180, tiltDeg));
  return { sky: 59.7 - 0.1388 * b + 0.001497 * b * b, ground: 90 - 0.5788 * b + 0.002693 * b * b };
}

// ---------------------------------------------------------------- irradiance level

/** Typical crystalline module efficiency change at low light (%), when the module has no data: [W/m², %]. */
export const TYPICAL_LOW_LIGHT: [number, number][] = [[800, -0.4], [600, -0.9], [400, -1.6], [200, -3.0]];

/** Efficiency change (%) against STC at an irradiance (W/m²); 0 at 1000 W/m² and above. Below the lowest point the last slope is extended, at most doubling. */
export function lowLightPct(g: number, table: [number, number][] = TYPICAL_LOW_LIGHT) {
  if (g >= 1000) return 0;
  const pts: [number, number][] = [...table, [1000, 0]].sort((a, b) => a[0] - b[0]) as [number, number][];
  const lo = pts[0][0];
  if (g < lo) {
    const y = pts[0][1];
    return Math.max(2 * y, y * (1 + (lo - Math.max(0, g)) / lo));
  }
  return interp(pts, g);
}

// ---------------------------------------------------------------- temperature

/** Air temperature through the day around the month's daytime mean (cool morning, warmest about 2 PM), °C. */
export function ambientAt(dayMeanC: number, hour: number) {
  return dayMeanC - 3 + 6 * Math.max(0, Math.sin((Math.PI * (hour - 7)) / 14));
}

/** PVsyst thermal parameters (Uv = 0: the average wind is inside Uc). */
export interface ThermalParams { alpha: number; etaPct: number; uv: number }
export const PVSYST_THERMAL: ThermalParams = { alpha: 0.9, etaPct: 21, uv: 0 };

/** PVsyst cell temperature (°C): Tc = Ta + α·G·(1 − η)/(Uc + Uv·wind). G = irradiance incident on the module, W/m². */
export function cellTemp(ambC: number, g: number, uc: number, p: Partial<ThermalParams> & { windMs?: number } = {}) {
  const t = { ...PVSYST_THERMAL, ...p };
  const u = Math.max(1, uc + t.uv * (p.windMs ?? 0));
  return ambC + (t.alpha * Math.max(0, g) * (1 - t.etaPct / 100)) / u;
}

/** Height (m, roof to panel middle) from which a structure counts as fully raised (free air behind). */
export const RAISED_MIN_M = 1.0;
export interface UcTiers { ucFlush: number; ucLow: number; ucRaised: number }
export const UC_TIERS: UcTiers = { ucFlush: 20, ucLow: 25, ucRaised: 29 };

/**
 * Heat-loss factor Uc (W/m²K) from the panel's height above the roof: flush on the roof / tin shed (< FLUSH_MAX_M)
 * 20 (PVsyst "semi-integrated"), a low rack on RCC (< 1 m) 25, a raised structure 29 (PVsyst "free-standing").
 * Unknown height → the low-rack value. The same rule on the base and the design side.
 */
export function ucFor(heightM: number | null | undefined, t: UcTiers = UC_TIERS) {
  if (heightM === null || heightM === undefined || !Number.isFinite(heightM)) return t.ucLow;
  if (heightM < FLUSH_MAX_M) return t.ucFlush;
  if (heightM < RAISED_MIN_M) return t.ucLow;
  return t.ucRaised;
}

// ---------------------------------------------------------------- inverter

/** Generic string-inverter efficiency curve: [% of rated AC output, efficiency %]. Euro efficiency 97.25 %. */
export const GENERIC_INV_CURVE: [number, number][] = [[5, 94], [10, 96], [20, 97.2], [30, 97.5], [50, 97.6], [75, 97.4], [100, 97.2]];

/** European weighted efficiency of a curve (%). */
export function euroEff(curve: [number, number][]) {
  const W: [number, number][] = [[5, 0.03], [10, 0.06], [20, 0.13], [30, 0.1], [50, 0.48], [100, 0.2]];
  return W.reduce((s, [x, w]) => s + w * invEffAt(curve, x), 0);
}

/** A curve scaled so its Euro efficiency (or, with `atMax`, its peak) equals `targetPct`. */
export function scaleCurve(curve: [number, number][], targetPct: number, atMax = false) {
  const ref = atMax ? Math.max(...curve.map((p) => p[1])) : euroEff(curve);
  const k = targetPct / ref;
  return curve.map(([x, y]) => [x, Math.min(99.5, y * k)] as [number, number]);
}

/**
 * Efficiency (%) at an output load (% of rated AC). Below the curve's first point the inverter's own losses stay
 * constant in watts (so efficiency falls towards 0 at no load); above the last point it holds.
 */
export function invEffAt(curve: [number, number][], outPct: number) {
  if (outPct <= 0) return 0;
  const [x0, y0] = curve[0];
  if (outPct >= x0) return interp(curve, outPct);
  const lossAbs = x0 * (100 / y0 - 1); // input-side loss at the first point, % of rating
  return (100 * outPct) / (outPct + lossAbs);
}

/**
 * One inverter step: DC power in (kW per kWp DC) → AC out, with the inverter rated `acNom` kW per kWp DC
 * (= 1 / DC-AC ratio). Returns the AC power, the conversion loss and the power clipped above the rating.
 */
export function inverterStep(pDc: number, acNom: number, curve: [number, number][] = GENERIC_INV_CURVE) {
  if (!(pDc > 0) || !(acNom > 0)) return { pac: 0, loss: Math.max(0, pDc || 0), clip: 0 };
  let eff = invEffAt(curve, ((pDc * 0.97) / acNom) * 100);
  for (let k = 0; k < 4; k++) eff = invEffAt(curve, ((pDc * eff) / 100 / acNom) * 100);
  const out = (pDc * eff) / 100;
  const clip = Math.max(0, out - acNom);
  return { pac: out - clip, loss: pDc - out, clip };
}

/** AC power after an ohmic loss of `fNomPct` at the rated power `pNom` (I² law: loss fraction ∝ P/Pnom). */
export function ohmicAfter(p: number, pNom: number, fNomPct: number) {
  if (!(p > 0) || !(pNom > 0)) return 0;
  return p * (1 - (fNomPct / 100) * (p / pNom));
}

/**
 * Yearly ohmic loss (% of energy) of a cable with an STC loss fraction `fStcPct` at reference power `pRef`, over
 * weighted power series (e.g. the clear and cloudy days of every month): Σ f·p²/pRef ÷ Σ p. About 0.4–0.6 × fStc.
 */
export function ohmicAnnual(fStcPct: number, series: { w: number; p: ArrayLike<number> }[], pRef = 1) {
  let lost = 0, e = 0;
  for (const s of series) for (let i = 0; i < s.p.length; i++) {
    const p = s.p[i];
    if (!(p > 0)) continue;
    e += s.w * p;
    lost += s.w * p * (fStcPct / 100) * (p / pRef);
  }
  return e > 0 ? (100 * lost) / e : 0;
}

// ---------------------------------------------------------------- weather mixture

/** A cloudy day of the mixture is this fraction of the clear day's irradiance. */
export const CLOUDY_K = 0.3;

/**
 * Two-day-type mixture: the share `fc` of clear days (the rest cloudy) that gives the month's average-day energy
 * `target` from a clear day's energy and a cloudy day's energy (default CLOUDY_K × clear). fc is clamped to 0..1;
 * the weights then carry a renormalisation so the mixture still holds `target` exactly:
 * mixture = wClear·clearDay + wCloudy·cloudyDay.
 */
export function dayMixture(target: number, clear: number, cloudy = CLOUDY_K * clear) {
  const span = clear - cloudy;
  const fc = span > 0 ? Math.min(1, Math.max(0, (target - cloudy) / span)) : 0;
  const mix = fc * clear + (1 - fc) * cloudy;
  const k = mix > 0 && target > 0 ? target / mix : mix > 0 ? 0 : 1;
  return { fc, renorm: k, wClear: fc * k, wCloudy: (1 - fc) * k };
}

// ---------------------------------------------------------------- P50 / Pxx

export interface UncertaintyTerm { label: string; pct: number }
/** Year-to-year uncertainty terms (σ, %), combined as √Σσ². Editable in the assumptions and printed. */
export const DEFAULT_UNCERTAINTY: UncertaintyTerm[] = [
  { label: "Weather, year to year (NASA POWER monthly, monsoon)", pct: 4.0 },
  { label: "Climate dataset long-term error (NASA POWER, haze-corrected)", pct: 5.0 },
  { label: "Model simplification (representative days, isotropic sky)", pct: 1.5 },
  { label: "PV module modelling / parameters", pct: 1.0 },
  { label: "Inverter efficiency", pct: 0.5 },
  { label: "Soiling and mismatch (dust)", pct: 1.5 },
  { label: "Degradation estimate", pct: 1.0 },
];
export const Z = { p75: 0.6745, p90: 1.2816, p95: 1.645, p99: 2.3263 } as const;

export function sigmaPct(terms: UncertaintyTerm[] = DEFAULT_UNCERTAINTY) {
  return Math.sqrt(terms.reduce((s, t) => s + t.pct * t.pct, 0));
}
/** P90 / P50 for the uncertainty terms (≈ 0.911 with the defaults). Use this; never hard-code it. */
export function p90Factor(terms: UncertaintyTerm[] = DEFAULT_UNCERTAINTY) {
  return 1 - (Z.p90 * sigmaPct(terms)) / 100;
}

export interface Pxx { sigmaPct: number; terms: UncertaintyTerm[]; p50: number; p75: number; p90: number; p95: number }
/** P50 → P75 / P90 / P95 (yearly values only; Gaussian, PVsyst convention Px = P50·(1 − z·σ)). Same unit as p50. */
export function pxx(p50: number, terms: UncertaintyTerm[] = DEFAULT_UNCERTAINTY): Pxx {
  const s = sigmaPct(terms);
  const at = (z: number) => Math.round(p50 * (1 - (z * s) / 100) * 10) / 10;
  return { sigmaPct: Math.round(s * 100) / 100, terms, p50: Math.round(p50 * 10) / 10, p75: at(Z.p75), p90: at(Z.p90), p95: at(Z.p95) };
}

/** Performance ratio of the average year: one figure for the pages, the PDF and the package (null when unknown). */
export function yearPr(e: { performanceRatio?: number | null; normalized?: { pr: number } | null }): number | null {
  const v = e.performanceRatio ?? e.normalized?.pr;
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}
/** Performance ratio of one month: units at the meter ÷ sunlight on the panel plane. The same for every table. */
export function monthPr(m: { clean: number; globInc?: number; pr?: number }): number | null {
  return m.globInc && m.globInc > 0 ? Math.round((m.clean / m.globInc) * 1000) / 1000 : m.pr ?? null;
}

export interface PxxRow {
  key: "P50" | "P75" | "P90" | "P95" | "P99";
  meaning: string;
  z: number;
  /** kWh per kWp a year, not rounded: round(perKwp × kWp) is the same whole number on every page. */
  perKwp: number;
  /** Share of P50 (1 = P50). */
  ofP50: number;
  /** This year's energy ÷ (the average year's sunlight on the panel plane × kWp); null when the PR is unknown. */
  pr: number | null;
}
/** Why the PR falls from row to row, in one sentence (PDF and pages). */
export const PXX_PR_NOTE = "PR here is the year's units divided by the sunlight of an average year on the panels: a poor year has less sun, so its figure is lower, not because the panels work worse.";
export const PXX_P99_NOTE = "P99 is the most cautious figure in use. There is no P100: the worst possible year has no fixed value.";
/**
 * The yearly figures P50 to P99 of an estimate (yearly values only). P50 and P90 are the estimate's own, so they equal
 * the headline figures; the others follow from P50 with the same uncertainty terms.
 */
export function pxxRows(e: { annual: { clean: number; p90?: number }; performanceRatio?: number | null; normalized?: { pr: number } | null }, terms: UncertaintyTerm[] = DEFAULT_UNCERTAINTY): PxxRow[] {
  const p50 = e.annual.clean, s = sigmaPct(terms), pr = yearPr(e);
  const row = (key: PxxRow["key"], meaning: string, z: number, perKwp = p50 * (1 - (z * s) / 100)): PxxRow => {
    const ofP50 = p50 > 0 ? perKwp / p50 : 0;
    return { key, meaning, z, perKwp, ofP50, pr: pr === null ? null : Math.round(pr * ofP50 * 1000) / 1000 };
  };
  return [
    row("P50", "average year", 0, p50),
    row("P75", "3 years in 4 reach this", Z.p75),
    row("P90", "9 years in 10 reach this", Z.p90, e.annual.p90 ?? undefined),
    row("P95", "19 years in 20 reach this", Z.p95),
    row("P99", "99 years in 100 reach this", Z.p99),
  ];
}

// ---------------------------------------------------------------- ageing

export interface AgingRow {
  year: number;
  /** (1 − d)^(N−1): year 1 is the P50 (first-year LID already inside). */
  factor: number;
  /** factor × (1 − 0.00158·(N−1)): plus the mismatch from modules ageing at different rates (engineering only). */
  withDispersion: number;
  /** Module warranty floor (one module, not the average), when the datasheet gives it. */
  warranty?: number;
  kwhPerKwp: number;
  cumulative: number;
}
/** Extra mismatch per year from the spread of module degradation rates (PVsyst example: 1.42 % at year 10). */
export const DISPERSION_PER_YR = 0.00158;

export function agingTable(p50: number, o: { degradationPctYr?: number; years?: number; degr1Pct?: number; degrYrPct?: number } = {}): AgingRow[] {
  const d = (o.degradationPctYr ?? 0.5) / 100;
  const rows: AgingRow[] = [];
  let cum = 0;
  for (let n = 1; n <= (o.years ?? 25); n++) {
    const factor = Math.pow(1 - d, n - 1);
    const kwh = p50 * factor;
    cum += kwh;
    const row: AgingRow = {
      year: n, factor: Math.round(factor * 10000) / 10000,
      withDispersion: Math.round(factor * (1 - DISPERSION_PER_YR * (n - 1)) * 10000) / 10000,
      kwhPerKwp: Math.round(kwh * 10) / 10, cumulative: Math.round(cum),
    };
    if (o.degr1Pct !== undefined && o.degrYrPct !== undefined) row.warranty = Math.round((1 - o.degr1Pct / 100 - (o.degrYrPct / 100) * (n - 1)) * 10000) / 10000;
    rows.push(row);
  }
  return rows;
}

// ---------------------------------------------------------------- misc

/** Monthly cleaned-panel soiling (%), washed every 1–2 weeks: pre-monsoon dust, monsoon rain washes (≈ 3 % a year). */
export const SOILING_CLEAN_MONTHLY = [3.5, 4, 4.5, 5, 4.5, 1.5, 1, 1, 1.5, 2, 3, 3.5];
