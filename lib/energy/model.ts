// Generation estimate for a rooftop system, per panel, as a PVsyst-style loss chain (revision 4):
//  • monthly solar resource for West Bengal (NASA POWER long-term averages, lowered 7.5 % for the haze of the
//    Gangetic plain, which satellite re-analysis over-reads; interpolated by latitude between Kolkata and Siliguri),
//  • hourly sun position (suncalc) and a standard irradiance model (constant daily clearness,
//    Collares-Pereira/Liu-Jordan diffuse fraction, isotropic sky transposition onto each panel),
//  • near shading from the 3D model: beam × (1 − ray-traced shaded fraction) at each half hour, sky diffuse ×
//    (1 − the panel's sky-view loss),
//  • the electrical effect of that shade on the strings (panels in series), as a factor per half hour on clear and on
//    cloudy days (lib/energy/shadeloss.ts; a usual stringing until the electrical design is saved),
//  • then, in PVsyst's order: IAM (Fresnel AR), soiling, irradiance level, temperature (PVsyst Uc), LID, module
//    mismatch, DC wiring, inverter (generic curve, clipping), AC wiring and unavailability → E_Grid = P50.
// Every month is run as a mix of clear and cloudy days holding the month's sunshine (lib/energy/losschain.ts).
// Results are stored per kWp, so changing the panel wattage just rescales them.
// Isomorphic (no three.js / DOM).
import { sunState, SIM_YEAR } from "@/lib/scene/sun";
import { istDate, istHour } from "@/lib/time";
import {
  ambientAt, agingTable, brandemuehlAngles, CLOUDY_K, cellTemp, chainFactor, chainFromValues, dayMixture, DEFAULT_UNCERTAINTY,
  FRESNEL_AR, GENERIC_INV_CURVE, iam, inverterStep, lowLightPct, ohmicAfter, p90Factor, pxx, SOILING_CLEAN_MONTHLY, TYPICAL_LOW_LIGHT,
  ucFor, UC_TIERS, type AgingRow, type LossKey, type LossStep, type Pxx, type UncertaintyTerm,
} from "./losschain";
import type { DayFactors, SeriesInfo, ShadeFacts } from "./shadeloss"; // types only: shadeloss.ts imports this file

export type { AgingRow, LossKey, LossStep, Pxx, UncertaintyTerm } from "./losschain";

const D2R = Math.PI / 180;

/** Monthly mean daily global horizontal irradiation (kWh/m²/day) and daytime air temperature (°C). */
const CLIMATE = {
  south: { lat: 22.57, ghi: [4.12, 4.76, 5.41, 5.78, 5.6, 4.39, 3.98, 4.07, 3.98, 4.26, 4.16, 3.89], temp: [22, 26, 31, 33, 33, 31, 30, 30, 30, 29, 26, 23] }, // Kolkata
  north: { lat: 26.72, ghi: [3.7, 4.35, 5.0, 5.18, 4.9, 4.07, 3.7, 3.89, 3.61, 4.07, 3.89, 3.61], temp: [18, 21, 25, 28, 29, 29, 29, 29, 28, 26, 23, 19] }, // Siliguri
};

export function siteClimate(lat: number) {
  const t = Math.min(1, Math.max(0, (lat - CLIMATE.south.lat) / (CLIMATE.north.lat - CLIMATE.south.lat)));
  const mix = (a: number[], b: number[]) => a.map((x, i) => x + (b[i] - x) * t);
  return { ghi: mix(CLIMATE.south.ghi, CLIMATE.north.ghi), temp: mix(CLIMATE.south.temp, CLIMATE.north.temp) };
}

export interface EnergyAssumptions {
  /** Soiling loss (%) per month when panels are NOT cleaned (dust builds up in the dry months; monsoon rain washes it). */
  soilingDirtyPct: number[];
  /** Soiling loss (%) with regular cleaning (every 1–2 weeks), yearly figure for display; the model uses the monthly profile when given. */
  soilingCleanPct: number;
  /** Soiling loss (%) per month with regular cleaning (never above the uncleaned value of that month). */
  soilingCleanMonthlyPct?: number[];
  /** Power temperature coefficient, %/°C (mono PERC ≈ −0.37). */
  tempCoeffPctPerC: number;
  /** Legacy (revision ≤ 3): cell temperature rise at 1000 W/m². Not used by the PVsyst thermal model. */
  cellRiseC?: number;
  /** Legacy (revision ≤ 3): lumped "other losses" (%). Now explicit steps; 0 and not used from revision 4. */
  otherLossPct: number;
  /** Legacy (revision ≤ 3): hidden margin for a weak year (%). Replaced by the explicit P90; 0 and not used from revision 4. */
  marginPct?: number;
  /** Inverter efficiency (%) for display: the Euro efficiency of the generic curve the model uses. */
  inverterEffPct: number;
  /** Ground reflectance. */
  albedo: number;
  // ---- revision 4 (PVsyst chain)
  /** PVsyst heat-loss factors Uc (W/m²K) by mounting height: flush < 0.35 m, low rack < 1 m, raised ≥ 1 m. */
  ucFlush: number;
  ucLow: number;
  ucRaised: number;
  /** Wind-dependent heat loss (W/m²K per m/s); 0 = average wind inside Uc (PVsyst recommendation). */
  uv: number;
  /** Absorption coefficient and module efficiency (%) of the thermal balance. */
  alpha: number;
  etaPct: number;
  /** IAM profile; "fresnel-ar" = PVsyst's default for AR-coated glass. */
  iamModel: "fresnel-ar";
  /** Low-light efficiency change (%) at W/m² (typical c-Si). */
  lowLight: [number, number][];
  /** Light-induced degradation (%), p-type PERC default. */
  lidPct: number;
  /** Module mismatch (%) at MPP. */
  mismatchPct: number;
  /** DC wiring loss (%) at STC; the energy loss follows I² (about half of it over a year). */
  dcOhmicStcPct: number;
  /** Inverter efficiency curve [% of rated AC output, %] and the DC/AC ratio the base estimate assumes. */
  inverterCurve: [number, number][];
  dcAcRef: number;
  /** AC wiring loss (%) at the inverter's rated power (I² law). */
  acOhmicStcPct: number;
  /** System unavailability (% of energy): grid outages, anti-islanding trips, maintenance. */
  unavailabilityPct: number;
  /** Spectral correction (%): negligible for crystalline silicon (PVsyst). */
  spectralPct: number;
  /** Far shading / horizon (%): no horizon profile; 3D objects are near shading. */
  farShadePct: number;
  /** Average module degradation (%/year) for the ageing table. */
  degradationPctYr: number;
  /** Year-to-year uncertainty terms (σ, %) for P50 → P90. */
  uncertainty: UncertaintyTerm[];
}

export const DEFAULT_ASSUMPTIONS: EnergyAssumptions = {
  soilingDirtyPct: [16, 19, 22, 24, 20, 8, 4, 4, 5, 9, 13, 15],
  soilingCleanPct: 3,
  soilingCleanMonthlyPct: SOILING_CLEAN_MONTHLY,
  tempCoeffPctPerC: -0.37,
  otherLossPct: 0,
  marginPct: 0,
  inverterEffPct: 97.25,
  albedo: 0.2,
  ...UC_TIERS,
  uv: 0,
  alpha: 0.9,
  etaPct: 21,
  iamModel: "fresnel-ar",
  lowLight: TYPICAL_LOW_LIGHT,
  lidPct: 2,
  mismatchPct: 2,
  dcOhmicStcPct: 1.5,
  inverterCurve: GENERIC_INV_CURVE,
  dcAcRef: 1.1,
  acOhmicStcPct: 1,
  unavailabilityPct: 2,
  spectralPct: 0,
  farShadePct: 0,
  degradationPctYr: 0.5,
  uncertainty: DEFAULT_UNCERTAINTY,
};

/** Revision-4 assumptions filled in over whatever a caller (or an old stored estimate) gives. */
function full(a?: Partial<EnergyAssumptions> | null): EnergyAssumptions {
  const out = { ...DEFAULT_ASSUMPTIONS } as EnergyAssumptions;
  if (a) for (const [k, v] of Object.entries(a)) if (v !== undefined && v !== null) (out as unknown as Record<string, unknown>)[k] = v;
  return out;
}

/** Cleaned-panel soiling (%) in a month (1-based): the monthly profile, never above the uncleaned value. */
export function cleanSoilingPct(a: Pick<EnergyAssumptions, "soilingCleanPct" | "soilingCleanMonthlyPct" | "soilingDirtyPct">, month: number) {
  const c = a.soilingCleanMonthlyPct?.[month - 1] ?? a.soilingCleanPct;
  const d = a.soilingDirtyPct?.[month - 1];
  return d === undefined ? c : Math.min(c, d);
}

export interface PanelGeom {
  /** Upward unit normal of the panel surface, model coordinates. */
  normal: [number, number, number];
  /** Relative weight — the panel's Wp when panels differ (default 1). */
  weight?: number;
  /** Share (0..1) of the panel's view of the sky (cos-weighted) blocked by the 3D model: cuts its sky-diffuse light. */
  skyShade?: number;
  /** PVsyst heat-loss factor Uc (W/m²K), from the panel's height (ucFor). Default: the low-rack value. */
  uc?: number;
}

export interface EnergyMonth {
  month: number;
  days: number;
  clean: number; // kWh/kWp in the month, cleaned regularly (E_Grid, P50)
  dirty: number; // kWh/kWp, never cleaned
  noShade: number; // kWh/kWp, cleaned, if nothing cast shade
  poa: number; // kWh/m² on the panels after near shading (average panel)
  // ---- revision 4 ("Balances and main results"; all per kWp or per m²)
  /** Global and diffuse horizontal irradiation, kWh/m². */
  globHor?: number;
  diffHor?: number;
  /** Daytime mean air temperature, °C. */
  tAmb?: number;
  /** Irradiation in the collector plane before any shading, kWh/m². */
  globInc?: number;
  /** Effective irradiation after near shading, IAM and soiling, kWh/m². */
  globEff?: number;
  /** Array DC energy at MPP, kWh/kWp. */
  eArray?: number;
  /** Normalised yields, kWh/kWp/day: reference Yr = GlobInc/1 kW/m², array Ya, final Yf; losses Lc = Yr − Ya, Ls = Ya − Yf. */
  yr?: number;
  ya?: number;
  yf?: number;
  lc?: number;
  ls?: number;
  /** Performance ratio Yf / Yr. */
  pr?: number;
  /** Share of clear days in the month's weather mixture. */
  fc?: number;
}

export interface EnergyEstimate {
  /** Half-hour time steps (IST hours) used for the daily profile. */
  hours: number[];
  /** Per kWp. */
  months: EnergyMonth[];
  /** profile[month-1][i] = average AC power, kW per kWp (cleaned), at hours[i] on a typical day (before unavailability). */
  profile: number[][];
  /** Same on a clear sunny day (cleaned panels). */
  profileClear?: number[][];
  /** Array DC power (kW/kWp at MPP, after DC wiring) on the typical day / a clear day / a cloudy day of the mixture. */
  profileDc?: number[][];
  profileClearDc?: number[][];
  profileCloudyDc?: number[][];
  /** p90 = poor year, 1 in 10 (kWh/kWp); clean = P50. */
  annual: { clean: number; dirty: number; noShade: number; p90?: number };
  /** PVsyst performance ratio: E_Grid / (GlobInc before shading × Pnom). */
  performanceRatio: number;
  assumptions: EnergyAssumptions;
  method: string;
  /** Model revision the figures were made with (absent = 1: before the haze and loss corrections). */
  rev?: number;
  /** Set when the figures were converted from an older revision (the revision they came from), not re-computed. */
  migratedFrom?: number;
  /** PVsyst-style loss diagram from GlobHor to E_Grid (yearly, per kWp). */
  lossChain?: LossStep[];
  /** Approved before the shade figure followed the loss list: it stays as in the approved PDF (lib/energy/shade-view.ts). */
  shadeAsApproved?: boolean;
  /** P50 / P75 / P90 / P95 (kWh/kWp per year). */
  pxx?: Pxx;
  /** 25-year ageing of the yearly yield. */
  aging?: AgingRow[];
  /** Strings the electrical effect of shade was worked out for, and its factors; missing = the figures hold only the light lost to shade. */
  series?: SeriesInfo;
  /** When the shade falls, on which panels and from what. */
  shade?: ShadeFacts;
  /** Yearly normalised yields (kWh/kWp/day) and PR. */
  normalized?: { yr: number; ya: number; yf: number; lc: number; ls: number; pr: number };
}

/** Daily-mean diffuse fraction from monthly clearness index (Collares-Pereira & Rabl style fit). */
function diffuseFraction(kt: number) {
  const k = Math.min(0.8, Math.max(0.3, kt));
  return Math.min(0.95, Math.max(0.1, 1.391 - 3.56 * k + 4.189 * k * k - 2.137 * k * k * k));
}

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export const STEP_H = 0.5;
export const PROFILE_HOURS = Array.from({ length: 29 }, (_, i) => 5 + i * STEP_H); // 5:00 … 19:00

export interface IrradianceAt {
  up: boolean;
  sun: [number, number, number];
  dni: number; // W/m²
  dhi: number;
  ghi: number;
  tempC: number;
}

const DOY0 = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
const factorCache = new Map<string, { kt: number; fd: number; g0: number; temp: number }>();

/** Month-level clearness, diffuse fraction and temperature for the site (cached). */
function monthFactors(lat: number, lng: number, month: number) {
  const key = `${lat.toFixed(3)},${lng.toFixed(3)},${month}`;
  const hit = factorCache.get(key);
  if (hit) return hit;
  const clim = siteClimate(lat);
  const g0 = 1361 * (1 + 0.033 * Math.cos((2 * Math.PI * (DOY0[month - 1] + 21)) / 365));
  let h0 = 0; // daily extraterrestrial horizontal irradiation, kWh/m² (5-min integration)
  for (let m = 0; m < 24 * 60; m += 5) {
    const st = sunState(istDate(SIM_YEAR, month, 21, m / 60), lat, lng, 0);
    if (st.up) h0 += (g0 * Math.sin(st.altitudeDeg * D2R) * 5) / 60 / 1000;
  }
  const kt = clim.ghi[month - 1] / h0;
  const f = { kt, fd: diffuseFraction(kt), g0, temp: clim.temp[month - 1] };
  factorCache.set(key, f);
  return f;
}

/** Monthly-average irradiance components at an instant (any day of `month`). */
export function irradianceAt(lat: number, lng: number, northOffsetDeg: number, date: Date, month: number): IrradianceAt {
  const f = monthFactors(lat, lng, month);
  const st = sunState(date, lat, lng, northOffsetDeg);
  const sinAlt = Math.sin(st.altitudeDeg * D2R);
  if (!st.up || sinAlt <= 0.02) return { up: false, sun: st.direction, dni: 0, dhi: 0, ghi: 0, tempC: f.temp };
  const ghi = f.kt * f.g0 * sinAlt; // constant clearness through the day
  const dhi = f.fd * ghi;
  return { up: true, sun: st.direction, dni: (ghi - dhi) / sinAlt, dhi, ghi, tempC: f.temp };
}

/**
 * Clear, sunny-day irradiance (Haurwitz clear-sky model) reduced for the typical haze of each month
 * in West Bengal (winter smog / dust is heavier than the monsoon-washed air).
 */
const HAZE = [0.92, 0.93, 0.94, 0.95, 0.96, 0.97, 0.97, 0.97, 0.96, 0.95, 0.93, 0.92];
const CLEAR_DIFFUSE = 0.2;
export function clearSkyAt(lat: number, lng: number, northOffsetDeg: number, date: Date, month: number): IrradianceAt {
  const st = sunState(date, lat, lng, northOffsetDeg);
  const cosZ = Math.sin(st.altitudeDeg * D2R);
  const temp = siteClimate(lat).temp[month - 1];
  if (!st.up || cosZ <= 0.02) return { up: false, sun: st.direction, dni: 0, dhi: 0, ghi: 0, tempC: temp };
  const ghi = 1098 * cosZ * Math.exp(-0.057 / cosZ) * HAZE[month - 1];
  const dhi = CLEAR_DIFFUSE * ghi;
  return { up: true, sun: st.direction, dni: (ghi - dhi) / cosZ, dhi, ghi, tempC: temp + 2 };
}

/** The representative day (21st) at each half hour. */
export function irradianceTable(lat: number, lng: number, northOffsetDeg: number, month: number) {
  return PROFILE_HOURS.map((h) => irradianceAt(lat, lng, northOffsetDeg, istDate(SIM_YEAR, month, 21, h), month));
}

/** Irradiance on one panel (W/m²): beam reduced by its shaded fraction, sky diffuse by its sky-view loss. */
export function panelPoa(n: [number, number, number], irr: IrradianceAt, shadedFraction: number, albedo: number, skyShade = 0) {
  if (!irr.up) return 0;
  const cosI = Math.max(0, n[0] * irr.sun[0] + n[1] * irr.sun[1] + n[2] * irr.sun[2]);
  const tilt = Math.max(-1, Math.min(1, n[1]));
  return irr.dni * cosI * (1 - shadedFraction) + irr.dhi * (1 + tilt) / 2 * (1 - skyShade) + irr.ghi * albedo * (1 - tilt) / 2;
}

// ---------------------------------------------------------------- the per-step chain

interface PanelCtx { n: [number, number, number]; w: number; cosT: number; sky: number; uc: number; iamSky: number; iamGnd: number }

function panelCtx(p: PanelGeom, a: EnergyAssumptions): PanelCtx {
  const cosT = Math.max(-1, Math.min(1, p.normal[1]));
  const ang = brandemuehlAngles(Math.acos(cosT) / D2R);
  return {
    n: p.normal, w: p.weight ?? 1, cosT, sky: Math.min(1, Math.max(0, p.skyShade ?? 0)), uc: p.uc ?? ucFor(null, a),
    iamSky: iam(ang.sky, FRESNEL_AR), iamGnd: iam(ang.ground, FRESNEL_AR),
  };
}

/** Weighted per-kWp sums of one instant over the panels (W/m² for light, kW/kWp for power). */
interface Step {
  glob: number; // in plane, no shading
  poa: number; // after near shading
  thru: number; // after IAM
  geff: number; // after soiling
  ll: number; temp: number; spec: number; elec: number; lid: number; mis: number; dc: number; // kW/kWp after each step
}
const ZERO: Step = { glob: 0, poa: 0, thru: 0, geff: 0, ll: 0, temp: 0, spec: 0, elec: 0, lid: 0, mis: 0, dc: 0 };

/**
 * The array at one instant, from the sky to DC: `scale` multiplies the irradiance (the cloudy day of the mixture),
 * `fr` the panels' beam shaded fractions (null = no shade at all, sky view included), `soil` %, `ambC` air °C, `ke` the
 * electrical factor of the shade on the strings.
 */
function arrayStep(ctx: PanelCtx[], wsum: number, irr: IrradianceAt, scale: number, fr: ArrayLike<number> | null, soil: number, ambC: number, a: EnergyAssumptions, ke = 1): Step {
  if (!irr.up || !ctx.length) return ZERO;
  const s = { ...ZERO };
  const tk = a.tempCoeffPctPerC / 100, keepSoil = 1 - soil / 100, keepSp = 1 - a.spectralPct / 100;
  const keepLid = 1 - a.lidPct / 100, keepMis = 1 - a.mismatchPct / 100, far = 1 - a.farShadePct / 100;
  ctx.forEach((c, k) => {
    const cosI = Math.max(0, c.n[0] * irr.sun[0] + c.n[1] * irr.sun[1] + c.n[2] * irr.sun[2]);
    const f = fr ? Math.min(1, Math.max(0, fr[k] ?? 0)) : 0;
    const skyShade = fr ? c.sky : 0;
    const beam = irr.dni * cosI * scale, sky = (irr.dhi * (1 + c.cosT) / 2) * scale, gnd = (irr.ghi * a.albedo * (1 - c.cosT) / 2) * scale;
    const glob = beam + sky + gnd;
    const bS = beam * far * (1 - f), sS = sky * far * (1 - skyShade); // far shading (horizon) before near shading
    const poa = bS + sS + gnd;
    const thru = bS * iam(Math.acos(Math.min(1, cosI)) / D2R, FRESNEL_AR) + sS * c.iamSky + gnd * c.iamGnd;
    const geff = thru * keepSoil;
    const pNom = geff / 1000;
    const pLL = pNom * (1 + lowLightPct(geff, a.lowLight) / 100);
    const tc = cellTemp(ambC, poa, c.uc, { alpha: a.alpha, etaPct: a.etaPct, uv: a.uv });
    const pT = Math.max(0, pLL * (1 + tk * (tc - 25)));
    const pSp = pT * keepSp, pSe = pSp * ke, pLid = pSe * keepLid, pMis = pLid * keepMis;
    const pDc = Math.max(0, pMis * (1 - (a.dcOhmicStcPct / 100) * pMis)); // I² law: loss fraction ∝ power
    s.glob += glob * c.w; s.poa += poa * c.w; s.thru += thru * c.w; s.geff += geff * c.w;
    s.ll += pLL * c.w; s.temp += pT * c.w; s.spec += pSp * c.w; s.elec += pSe * c.w; s.lid += pLid * c.w; s.mis += pMis * c.w; s.dc += pDc * c.w;
  });
  for (const k of Object.keys(s) as (keyof Step)[]) s[k] /= wsum;
  return s;
}

/** Inverter and AC wiring at the base DC/AC ratio: DC kW/kWp → [after efficiency, after clipping, after AC wiring]. */
function acStage(pDc: number, a: EnergyAssumptions) {
  const acNom = 1 / a.dcAcRef;
  const inv = inverterStep(pDc, acNom, a.inverterCurve);
  const out = inv.pac + inv.clip;
  return { inv: out, clip: inv.pac, ac: ohmicAfter(inv.pac, acNom, a.acOhmicStcPct) };
}

/** Estimated AC output (kW) of the whole system at an instant, given each panel's shaded fraction (no unavailability). */
export function instantOutputKw(o: {
  lat: number; lng: number; northOffsetDeg: number; date: Date; month: number;
  normals: [number, number, number][]; fractions: ArrayLike<number>; kwp: number; cleaned?: boolean;
  /** Per-panel weights (Wp) when panels differ. */
  weights?: number[];
  /** Per-panel sky-view loss (0..1) and heat-loss factor Uc, when known. */
  skyShade?: ArrayLike<number>;
  uc?: ArrayLike<number> | number;
  /** "clear" = a sunny day; "average" = long-term average weather (default). */
  sky?: "clear" | "average";
  /** Electrical effect of the shade on the strings at this moment (shadeloss.ts momentFactor), default 1. */
  seriesK?: number;
  assumptions?: EnergyAssumptions;
}) {
  const a = full(o.assumptions);
  const irr = o.sky === "clear"
    ? clearSkyAt(o.lat, o.lng, o.northOffsetDeg, o.date, o.month)
    : irradianceAt(o.lat, o.lng, o.northOffsetDeg, o.date, o.month);
  if (!irr.up || !o.normals.length) return 0;
  const soil = o.cleaned === false ? a.soilingDirtyPct[o.month - 1] ?? 0 : cleanSoilingPct(a, o.month);
  const ctx = o.normals.map((n, k) => panelCtx({
    normal: n, weight: o.weights?.[k] ?? 1, skyShade: o.skyShade?.[k],
    uc: typeof o.uc === "number" ? o.uc : o.uc?.[k],
  }, a));
  const wsum = ctx.reduce((s, c) => s + c.w, 0);
  if (!(wsum > 0)) return 0;
  const st = arrayStep(ctx, wsum, irr, 1, o.fractions, soil, ambientAt(irr.tempC, istHour(o.date)), a, o.seriesK ?? 1);
  return acStage(st.dc, a).ac * o.kwp;
}

/** Day sums (kWh/m² or kWh/kWp) of the chain's levels plus the DC and AC power at each half hour. */
interface DayRun {
  ghi: number; dhi: number; glob: number; poa: number; thru: number; geff: number;
  ll: number; temp: number; spec: number; elec: number; lid: number; mis: number; dc: number; inv: number; clip: number; ac: number;
  dcAt: number[]; acAt: number[];
}
const newDay = (): DayRun => ({ ghi: 0, dhi: 0, glob: 0, poa: 0, thru: 0, geff: 0, ll: 0, temp: 0, spec: 0, elec: 0, lid: 0, mis: 0, dc: 0, inv: 0, clip: 0, ac: 0, dcAt: [], acAt: [] });

function addStep(d: DayRun, irr: IrradianceAt, scale: number, s: Step, a: EnergyAssumptions, power: boolean) {
  const h = STEP_H;
  d.ghi += (irr.up ? irr.ghi * scale : 0) * h / 1000;
  d.dhi += (irr.up ? irr.dhi * scale : 0) * h / 1000;
  d.glob += s.glob * h / 1000; d.poa += s.poa * h / 1000; d.thru += s.thru * h / 1000; d.geff += s.geff * h / 1000;
  if (!power) return;
  const ac = acStage(s.dc, a);
  d.ll += s.ll * h; d.temp += s.temp * h; d.spec += s.spec * h; d.elec += s.elec * h; d.lid += s.lid * h; d.mis += s.mis * h; d.dc += s.dc * h;
  d.inv += ac.inv * h; d.clip += ac.clip * h; d.ac += ac.ac * h;
  d.dcAt.push(s.dc); d.acAt.push(ac.ac);
}

type Level = Exclude<keyof DayRun, "dcAt" | "acAt">;
const LEVELS: Level[] = ["ghi", "dhi", "glob", "poa", "thru", "geff", "ll", "temp", "spec", "elec", "lid", "mis", "dc", "inv", "clip", "ac"];
const POWER: Level[] = ["ll", "temp", "spec", "elec", "lid", "mis", "dc", "inv", "clip", "ac"];

/**
 * Full-year estimate. `shadeAt(month, hour)` returns each panel's shaded fraction (0..1), in the same
 * order as `panels`. `series` = the electrical effect of that shade on the strings (shadeloss.ts seriesYear on the same
 * shade); without it the figures hold only the light lost to shade.
 */
export function estimateEnergy(o: {
  lat: number;
  lng: number;
  northOffsetDeg: number;
  panels: PanelGeom[];
  shadeAt: (month: number, hour: number) => ArrayLike<number>;
  assumptions?: EnergyAssumptions;
  series?: SeriesInfo;
  shade?: ShadeFacts;
}): EnergyEstimate {
  const keOf = (sky: keyof DayFactors, month: number, i: number) => o.series?.k[sky]?.[month - 1]?.[i] ?? 1;
  const a = full(o.assumptions);
  const ctx = o.panels.map((p) => panelCtx(p, a));
  const wsum = Math.max(1e-9, ctx.reduce((s, c) => s + c.w, 0));
  const unav = 1 - a.unavailabilityPct / 100;
  const clim = siteClimate(o.lat);
  const months: EnergyMonth[] = [];
  const profile: number[][] = [], profileClear: number[][] = [], profileDc: number[][] = [], profileClearDc: number[][] = [], profileCloudyDc: number[][] = [];
  const year = Object.fromEntries(LEVELS.map((k) => [k, 0])) as Record<Level, number>;
  for (let month = 1; month <= 12; month++) {
    const d = DAYS[month - 1];
    const T = clim.temp[month - 1];
    const soilC = cleanSoilingPct(a, month), soilD = a.soilingDirtyPct[month - 1] ?? soilC;
    // variant: [shaded?, soiling]
    const variants = [{ shade: true, soil: soilC }, { shade: true, soil: soilD }, { shade: false, soil: soilC }];
    const runs = variants.map(() => ({ avg: newDay(), clear: newDay(), cloudy: newDay() }));
    const table = irradianceTable(o.lat, o.lng, o.northOffsetDeg, month);
    table.forEach((irr, i) => {
      const h = PROFILE_HOURS[i];
      const clear = clearSkyAt(o.lat, o.lng, o.northOffsetDeg, istDate(SIM_YEAR, month, 21, h), month);
      const f = irr.up || clear.up ? o.shadeAt(month, h) : null;
      variants.forEach((v, j) => {
        const fr = v.shade ? f ?? [] : null;
        const r = runs[j];
        addStep(r.avg, irr, 1, arrayStep(ctx, wsum, irr, 1, fr, v.soil, ambientAt(T, h), a), a, false);
        addStep(r.clear, clear, 1, arrayStep(ctx, wsum, clear, 1, fr, v.soil, ambientAt(clear.tempC, h), a, v.shade ? keOf("clear", month, i) : 1), a, true);
        addStep(r.cloudy, clear, CLOUDY_K, arrayStep(ctx, wsum, clear, CLOUDY_K, fr, v.soil, ambientAt(T, h), a, v.shade ? keOf("cloudy", month, i) : 1), a, true);
      });
    });
    // each variant: the clear/cloudy mixture holding the average day's effective irradiation
    const mixed = runs.map((r) => {
      const m = dayMixture(r.avg.geff, r.clear.geff, r.cloudy.geff);
      const lv = {} as Record<Level, number>;
      for (const k of LEVELS) lv[k] = POWER.includes(k) ? m.wClear * r.clear[k] + m.wCloudy * r.cloudy[k] : r.avg[k];
      return { m, lv, r };
    });
    const [C, Dt, F] = mixed;
    const grid = (x: typeof C) => x.lv.ac * unav;
    for (const k of LEVELS) year[k] += C.lv[k] * d;
    const clean = grid(C) * d, globInc = C.lv.glob * d, eArray = C.lv.dc * d;
    const yr = C.lv.glob, ya = C.lv.dc, yf = grid(C);
    months.push({
      month, days: d, clean: round1(clean), dirty: round1(grid(Dt) * d), noShade: round1(grid(F) * d), poa: round1(C.lv.poa * d),
      globHor: round1(C.lv.ghi * d), diffHor: round1(C.lv.dhi * d), tAmb: round1(T), globInc: round1(globInc), globEff: round1(C.lv.geff * d),
      eArray: round1(eArray), yr: round2(yr), ya: round2(ya), yf: round2(yf), lc: round2(yr - ya), ls: round2(ya - yf),
      pr: yr > 0 ? round3(yf / yr) : 0, fc: round2(C.m.fc),
    });
    const mix = (x: number[], y: number[]) => x.map((v, i) => round3(C.m.wClear * v + C.m.wCloudy * (y[i] ?? 0)));
    profile.push(mix(C.r.clear.acAt, C.r.cloudy.acAt));
    profileClear.push(C.r.clear.acAt.map(round3));
    profileDc.push(mix(C.r.clear.dcAt, C.r.cloudy.dcAt));
    profileClearDc.push(C.r.clear.dcAt.map(round3));
    profileCloudyDc.push(C.r.cloudy.dcAt.map(round3));
  }
  const sum = (k: "clean" | "dirty" | "noShade") => round1(months.reduce((s, m) => s + m[k], 0));
  const annual = { clean: sum("clean"), dirty: sum("dirty"), noShade: sum("noShade"), p90: 0 };
  annual.p90 = round1(annual.clean * p90Factor(a.uncertainty));
  const globInc = year.glob;
  const lossChain = baseChain({
    globHor: year.ghi, globInc, farShade: globInc * (1 - a.farShadePct / 100), nearShade: year.poa, iam: year.thru, soiling: year.geff, globEff: year.geff,
    irrLevel: year.ll, temperature: year.temp, spectral: year.spec, ...(o.series ? { shadeElec: year.elec } : {}), lid: year.lid, mismatch: year.mis, dcOhmic: year.dc, eArray: year.dc,
    invEff: year.inv, invClip: year.clip, acOhmic: year.ac, unavailability: year.ac * unav, eGrid: year.ac * unav,
  });
  return {
    hours: PROFILE_HOURS,
    months,
    profile,
    profileClear,
    profileDc,
    profileClearDc,
    profileCloudyDc,
    annual,
    performanceRatio: globInc > 0 ? round3(annual.clean / globInc) : 0,
    assumptions: a,
    rev: MODEL_REV,
    lossChain,
    pxx: pxx(annual.clean, a.uncertainty),
    aging: agingTable(annual.clean, { degradationPctYr: a.degradationPctYr }),
    normalized: normalized(globInc, year.dc, annual.clean),
    ...(o.series ? { series: o.series } : {}),
    ...(o.shade ? { shade: o.shade } : {}),
    method:
      "PVsyst-style estimate per kWp (P50, average year): long-term average sunshine for West Bengal (NASA POWER, haze-corrected), sun position " +
      "every 30 min on the 21st of each month as a mix of clear and cloudy days, irradiance on each panel's actual tilt and direction, near shading " +
      `from the 3D model (direct and sky light)${o.series ? ` and its electrical effect on the strings (${o.series.stringing === "design" ? "as designed" : "a usual stringing, until the electrical design is saved"})` : ""}, ` +
      "reflection at the glass, dust, low light, panel temperature, first-year settling (LID), mismatch, " +
      "wiring, inverter and grid availability.",
  };
}

function normalized(globInc: number, eArray: number, eGrid: number) {
  const yr = globInc / 365, ya = eArray / 365, yf = eGrid / 365;
  return { yr: round2(yr), ya: round2(ya), yf: round2(yf), lc: round2(yr - ya), ls: round2(ya - yf), pr: yr > 0 ? round3(yf / yr) : 0 };
}

const CHAIN_META: NonNullable<Parameters<typeof chainFromValues>[1]> = {
  globHor: { source: "model", note: "Long-term monthly averages for West Bengal (NASA POWER), with the haze of the plains counted" },
  globInc: { source: "model", note: "Isotropic sky, ground albedo 0.2" },
  farShade: { source: "pvsyst", note: "No horizon profile; 3D objects count as near shading" },
  nearShade: { source: "ray-traced", note: "Direct light ray-traced every 30 min; sky light by each panel's view of the sky" },
  iam: { source: "pvsyst", note: "PVsyst default Fresnel profile, anti-reflective glass" },
  soiling: { source: "model", note: "Cleaned every 1–2 weeks: 1–5 % by month (pre-monsoon dust, monsoon rain)" },
  globEff: { source: "model" },
  irrLevel: { source: "model", note: "Typical crystalline module at low light" },
  temperature: { source: "pvsyst", note: "PVsyst thermal model, Uc by mounting height, −0.37 %/°C" },
  shadeElec: { source: "ray-traced", note: "Panels in a string carry one current: a shadow on one holds back the others or switches part of it out (three bypass diodes per panel)" },
  spectral: { source: "pvsyst", note: "PVsyst: spectral dependency of crystalline silicon is negligible" },
  lid: { source: "pvsyst", note: "PVsyst proposed default for p-type (PERC) modules" },
  mismatch: { source: "pvsyst", note: "PVsyst default 2 % at MPP" },
  dcOhmic: { source: "pvsyst", note: "1.5 % at STC; the loss follows the current squared" },
  eArray: { source: "model" },
  invEff: { source: "model", note: "Generic string-inverter curve, Euro efficiency 97.25 %" },
  invClip: { source: "model", note: "At DC/AC 1.1 on clear and cloudy days; clipping within the half hour and at cloud edges is not modelled" },
  acOhmic: { source: "pvsyst", note: "1 % at the inverter's rated power; the loss follows the current squared" },
  unavailability: { source: "pvsyst", note: "PVsyst default: about 7 days a year of grid outages, trips and maintenance" },
  eGrid: { source: "model", note: "Expected, average year (P50)" },
};

function baseChain(values: Partial<Record<LossKey, number>>, extraNote?: string): LossStep[] {
  const meta = extraNote ? { ...CHAIN_META, globHor: { ...CHAIN_META.globHor, note: extraNote } } : CHAIN_META;
  return chainFromValues(values, meta);
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;
const round3 = (x: number) => Math.round(x * 1000) / 1000;

// ---------------------------------------------------------------- revisions and migration

/**
 * Revision 2: sunshine lowered 7.5 % for haze, other losses 8 → 10 %, dust 2 → 3 % washed and up to 24 % unwashed.
 * Revision 3: dust with regular washing 3 → 5 %, other losses 10 → 12 %, and a 5 % margin for a weaker year.
 * Revision 4: the PVsyst loss chain (explicit IAM, low light, PVsyst thermal, LID, mismatch, wiring, inverter curve,
 * unavailability; diffuse near shading; clear/cloudy day mixture); the hidden margin is gone: the figure is the
 * P50 (average year) and the P90 is given next to it.
 */
export const MODEL_REV = 4;
const GHI_CUT = 0.925;

/** Revision-3 assumptions, frozen: the target of the rev 1/2 → 3 correction and the rev-3 reference chain. */
const REV3 = {
  soilingDirtyPct: [16, 19, 22, 24, 20, 8, 4, 4, 5, 9, 13, 15],
  soilingCleanPct: 5, tempCoeffPctPerC: -0.37, cellRiseC: 25, otherLossPct: 12, marginPct: 5, inverterEffPct: 97, albedo: 0.2,
};

/**
 * Revision 3 → 4, per month: new / old monthly yield of the reference system (Kolkata 22.57 N 88.36 E, one panel
 * facing south at 15°, unshaded, raised structure Uc 29), FROZEN so a later change of the chain never silently
 * changes old estimates. tests/energy-pvsyst.test.ts recomputes them (referenceKm) and checks them within 0.2 %.
 */
export const K_M_REV3_TO_4 = [1.0606, 1.0578, 1.0497, 1.043, 1.0435, 1.0709, 1.0776, 1.0785, 1.0763, 1.0772, 1.0718, 1.0637];
/** Array DC energy per AC energy before unavailability (inverter + AC wiring) of the same reference, frozen. */
export const DC_PER_AC_REV4 = 1.0337;

/** Reference system of the migration constants (and of the k_m test). */
export const REFERENCE = { lat: 22.57, lng: 88.36, tiltDeg: 15, uc: 29 } as const;
const refNormal = (): [number, number, number] => [0, Math.cos(REFERENCE.tiltDeg * D2R), Math.sin(REFERENCE.tiltDeg * D2R)];

let refCache: EnergyEstimate | null = null;
/** The reference system on the current chain (computed once; used for display-only ratios of converted estimates). */
function referenceRun(): EnergyEstimate {
  refCache ??= estimateEnergy({ lat: REFERENCE.lat, lng: REFERENCE.lng, northOffsetDeg: 0, panels: [{ normal: refNormal(), uc: REFERENCE.uc }], shadeAt: () => [0] });
  return refCache;
}

/** Recomputes the rev 3 → 4 constants from the live chains (for the test that guards the frozen values). */
export function referenceKm() {
  const site = { lat: REFERENCE.lat, lng: REFERENCE.lng, northOffsetDeg: 0, shadeAt: () => [0] };
  const e4 = estimateEnergy({ ...site, panels: [{ normal: refNormal(), uc: REFERENCE.uc }] });
  const e3 = estimateEnergyRev3({ ...site, panels: [{ normal: refNormal() }] });
  const km = e4.months.map((m, i) => m.clean / e3.months[i].clean);
  const ac = e4.months.reduce((s, m) => s + m.clean, 0) / (1 - e4.assumptions.unavailabilityPct / 100);
  const dcPerAc = e4.months.reduce((s, m) => s + (m.eArray ?? 0), 0) / ac;
  return { km, dcPerAc };
}

/** The frozen revision-3 chain (average day, lumped losses, 5 % margin). Kept only for the migration constants and tests. */
export function estimateEnergyRev3(o: { lat: number; lng: number; northOffsetDeg: number; panels: { normal: [number, number, number]; weight?: number }[]; shadeAt: (month: number, hour: number) => ArrayLike<number> }): EnergyEstimate {
  const a = REV3;
  const ac = (poa: number, tempC: number, soil: number) => {
    if (poa <= 0) return 0;
    const temp = 1 + (a.tempCoeffPctPerC / 100) * (tempC + (a.cellRiseC * poa) / 1000 - 25);
    return (poa / 1000) * temp * (1 - soil / 100) * (1 - a.otherLossPct / 100) * (a.inverterEffPct / 100) * (1 - a.marginPct / 100);
  };
  const n = Math.max(1e-9, o.panels.reduce((s, p) => s + (p.weight ?? 1), 0));
  const months: EnergyMonth[] = [], profile: number[][] = [], profileClear: number[][] = [];
  let poaYear = 0;
  for (let month = 1; month <= 12; month++) {
    let clean = 0, dirty = 0, noShade = 0, poaDay = 0;
    const row: number[] = [], rowClear: number[] = [];
    irradianceTable(o.lat, o.lng, o.northOffsetDeg, month).forEach((irr, i) => {
      const f = irr.up ? o.shadeAt(month, PROFILE_HOURS[i]) : null;
      const clear = clearSkyAt(o.lat, o.lng, o.northOffsetDeg, istDate(SIM_YEAR, month, 21, PROFILE_HOURS[i]), month);
      let sunny = 0, c = 0, dd = 0, fr = 0, ps = 0;
      if (clear.up && f) o.panels.forEach((p, k) => { sunny += ac(panelPoa(p.normal, clear, f[k] ?? 0, a.albedo), clear.tempC, a.soilingCleanPct) * (p.weight ?? 1); });
      if (irr.up) o.panels.forEach((p, k) => {
        const w = p.weight ?? 1, poa = panelPoa(p.normal, irr, f![k] ?? 0, a.albedo);
        ps += poa * w; c += ac(poa, irr.tempC, a.soilingCleanPct) * w; dd += ac(poa, irr.tempC, a.soilingDirtyPct[month - 1]) * w;
        fr += ac(panelPoa(p.normal, irr, 0, a.albedo), irr.tempC, a.soilingCleanPct) * w;
      });
      rowClear.push(round3(sunny / n)); row.push(round3(c / n));
      clean += (c / n) * STEP_H; dirty += (dd / n) * STEP_H; noShade += (fr / n) * STEP_H; poaDay += ((ps / n) * STEP_H) / 1000;
    });
    const d = DAYS[month - 1];
    months.push({ month, days: d, clean: round1(clean * d), dirty: round1(dirty * d), noShade: round1(noShade * d), poa: round1(poaDay * d) });
    profile.push(row); profileClear.push(rowClear); poaYear += poaDay * d;
  }
  const sum = (k: "clean" | "dirty" | "noShade") => round1(months.reduce((s, m) => s + m[k], 0));
  const annual = { clean: sum("clean"), dirty: sum("dirty"), noShade: sum("noShade") };
  return {
    hours: PROFILE_HOURS, months, profile, profileClear, annual, performanceRatio: poaYear > 0 ? round3(annual.clean / poaYear) : 0,
    assumptions: { ...full(null), ...a } as EnergyAssumptions, rev: 3, method: "Revision-3 estimate",
  };
}

const fin = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
/** A stored number, else the fallback (else 0): old or damaged estimates must not turn the figures into NaN. */
const num = (x: unknown, fallback?: unknown) => (fin(x) ? x : fin(fallback) ? fallback : 0);

/** Revision 1/2 → 3 (the earlier scalar corrections, against the frozen revision-3 values). */
function toRev3(e: EnergyEstimate): EnergyEstimate {
  const o = e.assumptions ?? ({} as EnergyAssumptions), n = REV3;
  const keep = (pct: number | undefined) => 1 - (pct ?? 0) / 100;
  const ghi = (e.rev ?? 1) < 2 ? GHI_CUT : 1; // the haze cut came with revision 2
  const loss = (keep(n.otherLossPct) / keep(o.otherLossPct)) * (keep(n.marginPct) / keep(o.marginPct));
  const kc = ghi * loss * (keep(n.soilingCleanPct) / keep(o.soilingCleanPct));
  const months = e.months.map((m, i) => {
    const kd = ghi * loss * (keep(n.soilingDirtyPct[i]) / keep(o.soilingDirtyPct?.[i] ?? 0));
    // a stored month without its sunlight keeps it missing (rev3to4 then falls back to the reference system)
    return { ...m, clean: m.clean * kc, dirty: m.dirty * kd, noShade: m.noShade * kc, poa: fin(m.poa) ? m.poa * ghi : (undefined as unknown as number) };
  });
  return {
    ...e, months,
    profile: e.profile?.map((r) => r.map((x) => x * kc)) as number[][],
    profileClear: e.profileClear?.map((r) => r.map((x) => (x * kc) / ghi)), // a clear day has no haze cut
    assumptions: { ...o, soilingDirtyPct: n.soilingDirtyPct, soilingCleanPct: n.soilingCleanPct, otherLossPct: n.otherLossPct, marginPct: n.marginPct },
    rev: 3,
  };
}

/** Revision 3 → 4 by the frozen monthly factors; the loss chain and the other revision-4 fields are synthesised. */
function rev3to4(e: EnergyEstimate, from: number): EnergyEstimate {
  const o = e.assumptions ?? ({} as EnergyAssumptions);
  const a = full({ soilingDirtyPct: o.soilingDirtyPct?.length === 12 ? o.soilingDirtyPct : DEFAULT_ASSUMPTIONS.soilingDirtyPct });
  const unav = 1 - a.unavailabilityPct / 100;
  const keep = (pct: number | undefined) => 1 - (pct ?? 0) / 100;
  const ref = referenceRun();
  const ratio = (x: number | undefined, y: number | undefined) => (x && y ? x / y : 0);
  const months: EnergyMonth[] = e.months.map((m, i) => {
    const km = K_M_REV3_TO_4[i] ?? 1;
    const kd = km * (keep(o.soilingCleanPct ?? REV3.soilingCleanPct) / keep(cleanSoilingPct(a, i + 1)));
    const clean = num(m.clean) * km, noShade = num(m.noShade, m.clean) * km, dirty = num(m.dirty, m.clean) * kd;
    const r = ref.months[i] ?? ref.months[0];
    // sunlight on the panels: the stored one, else the reference system's sunlight per unit of yield (unshaded)
    const poa = fin(m.poa) && m.poa > 0 ? m.poa : clean * ratio(r.globInc, r.clean);
    const globInc = clean > 0 && noShade > 0 ? (poa * noShade) / clean : poa;
    const globHor = globInc * ratio(r.globHor, r.globInc);
    const globEff = globInc * (noShade > 0 ? clean / noShade : 1) * ratio(r.globEff, r.globInc);
    const eArray = (clean / unav) * DC_PER_AC_REV4;
    const d = m.days || DAYS[i];
    const yr = globInc / d, ya = eArray / d, yf = clean / d;
    return {
      ...m, clean: round1(clean), dirty: round1(dirty), noShade: round1(noShade),
      globHor: round1(globHor), diffHor: round1(globHor * ratio(r.diffHor, r.globHor)), globInc: round1(globInc), globEff: round1(globEff), eArray: round1(eArray),
      yr: round2(yr), ya: round2(ya), yf: round2(yf), lc: round2(yr - ya), ls: round2(ya - yf), pr: yr > 0 ? round3(yf / yr) : 0,
    };
  });
  const sum = (f: (m: EnergyMonth) => number) => months.reduce((t, m) => t + f(m), 0);
  const annual = { clean: round1(sum((m) => m.clean)), dirty: round1(sum((m) => m.dirty)), noShade: round1(sum((m) => m.noShade)), p90: 0 };
  annual.p90 = round1(annual.clean * p90Factor(a.uncertainty));
  const globInc = sum((m) => m.globInc ?? 0), globEff = sum((m) => m.globEff ?? 0), eArray = sum((m) => m.eArray ?? 0);
  // loss chain: the reference system's step losses, this estimate's own shade, levels pinned to its own figures
  const k = (key: LossKey) => { const s = ref.lossChain?.find((x) => x.key === key); return s ? chainFactor(s) : 1; };
  const shadeKeep = annual.noShade > 0 ? annual.clean / annual.noShade : 1;
  const nearShade = globInc * k("farShade") * shadeKeep, iamL = nearShade * k("iam");
  const irr = globEff * k("irrLevel");
  const dcTail = k("spectral") * k("lid") * k("mismatch") * k("dcOhmic");
  const temperature = dcTail > 0 ? eArray / dcTail : eArray; // the reference's thermal loss, adjusted to land on this EArray
  const acBefore = annual.clean / unav, invClip = acBefore / (k("acOhmic") || 1);
  const values: Partial<Record<LossKey, number>> = {
    globHor: sum((m) => m.globHor ?? 0), globInc, farShade: globInc * k("farShade"), nearShade, iam: iamL, soiling: globEff, globEff,
    irrLevel: irr, temperature, spectral: temperature * k("spectral"), lid: temperature * k("spectral") * k("lid"),
    mismatch: temperature * k("spectral") * k("lid") * k("mismatch"), dcOhmic: eArray, eArray,
    invEff: invClip / (k("invClip") || 1), invClip, acOhmic: acBefore, unavailability: annual.clean, eGrid: annual.clean,
  };
  // an estimate stored without its day curves: the reference system's, scaled to this estimate's months
  const profile = Array.isArray(e.profile) && e.profile.length
    ? e.profile.map((row, mi) => row.map((x) => round3((x * (K_M_REV3_TO_4[mi] ?? 1)) / unav)))
    : ref.profile.map((row, mi) => row.map((x) => round3(x * ratio(months[mi]?.clean, ref.months[mi]?.clean))));
  const profileClear = e.profileClear?.map((row, mi) => row.map((x) => round3((x * (K_M_REV3_TO_4[mi] ?? 1)) / unav)));
  return {
    ...e,
    months, annual, profile, profileClear,
    profileDc: profile.map((row) => row.map((x) => round3(x * DC_PER_AC_REV4))),
    profileClearDc: profileClear?.map((row) => row.map((x) => round3(x * DC_PER_AC_REV4))),
    performanceRatio: globInc > 0 ? round3(annual.clean / globInc) : e.performanceRatio,
    assumptions: a,
    lossChain: baseChain(values, "Converted from the older model: re-process the design for final figures"),
    pxx: pxx(annual.clean, a.uncertainty),
    aging: agingTable(annual.clean, { degradationPctYr: a.degradationPctYr }),
    normalized: normalized(globInc, eArray, annual.clean),
    rev: MODEL_REV,
    migratedFrom: from,
    method: `${e.method ?? ""} (Converted from model revision ${from}; re-process the design for final figures.)`.trim(),
  };
}

/**
 * A stored estimate, brought up to the current revision. Rather than ray-trace every old project again, older figures
 * are rescaled: rev 1/2 → 3 by the earlier scalar corrections, rev 3 → 4 by frozen monthly factors of a reference
 * system (no diffuse sky shading, raised-structure temperature), so they match a fresh run within about 1.5 %. The
 * result carries `migratedFrom`. Not persisted; applied on every read. A current estimate is returned unchanged.
 */
export function readEstimate(json: unknown): EnergyEstimate | null {
  const e = (json ?? null) as EnergyEstimate | null;
  if (!e || !Array.isArray(e.months)) return e;
  const rev = e.rev ?? 1;
  if (rev >= MODEL_REV) return e;
  return rev3to4(rev < 3 ? toRev3(e) : e, rev);
}

/** Scales a per-kWp estimate to a system size. */
export function scaleEstimate(e: EnergyEstimate, kwp: number) {
  return {
    annualClean: Math.round(e.annual.clean * kwp),
    annualDirty: Math.round(e.annual.dirty * kwp),
    annualNoShade: Math.round(e.annual.noShade * kwp),
    months: e.months.map((m) => ({ ...m, clean: Math.round(m.clean * kwp), dirty: Math.round(m.dirty * kwp), noShade: Math.round(m.noShade * kwp) })),
  };
}

/** Panel tilt (° from horizontal) and facing direction (compass °) from a model-space normal. */
export function tiltAzimuth(n: [number, number, number], northOffsetDeg: number) {
  const tilt = (Math.acos(Math.max(-1, Math.min(1, n[1]))) * 180) / Math.PI;
  const model = (Math.atan2(n[0], -n[2]) * 180) / Math.PI;
  const azimuth = (((model + northOffsetDeg) % 360) + 360) % 360;
  return { tilt, azimuth };
}
