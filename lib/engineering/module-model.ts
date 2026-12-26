// How one module behaves away from STC, using everything a PVsyst .PAN file gives (hand-entered modules
// fall back to typical crystalline-silicon behaviour):
//  • incidence angle modifier (IAM) — reflection off the glass when the sun is low on the panel
//    (PVsyst's default "Fresnel, AR coating" profile when the module has none),
//  • low-light efficiency — how much efficiency drops at 200–800 W/m²,
//  • the one-diode model — module Voc / Vmp at any cell temperature and irradiance,
//  • power tolerance — the "module quality" gain of a positive-only sorted module,
//  • the array's DC side over a year (`dcRun`): IAM → dust → low light → PVsyst cell temperature → LID →
//    mismatch → DC wiring, on the same clear / cloudy day mixture as the generation estimate. The electrical design
//    runs it twice on the same sky — once with the estimate's own assumptions, once with this module and mounting —
//    and applies only the ratio to the estimate, so nothing is counted twice.
import { clearSkyAt, irradianceTable, PROFILE_HOURS, STEP_H, type IrradianceAt } from "@/lib/energy/model";
import {
  ambientAt, brandemuehlAngles, cellTemp as pvsystCellTemp, CLOUDY_K, dayMixture, FRESNEL_AR, iam as iamOf, lowLightPct,
  SOILING_CLEAN_MONTHLY, TYPICAL_LOW_LIGHT, UC_TIERS,
} from "@/lib/energy/losschain";
import { SIM_YEAR } from "@/lib/scene/sun";
import { istDate } from "@/lib/time";
import type { ModuleSpec, OrientationGroup } from "./types";

/** Typical crystalline module efficiency change at low light (%), when the module has no data (one source: lib/energy/losschain). */
export { TYPICAL_LOW_LIGHT };

const K_B = 8.617333e-5; // Boltzmann constant / q (V/K)
const D2R = Math.PI / 180;

const sorted = (pts: [number, number][]) => [...pts].sort((a, b) => a[0] - b[0]);

/** The module's IAM profile (its PAN file's), else PVsyst's default "Fresnel, AR coating". */
export function iamTable(m: Pick<ModuleSpec, "iam">): [number, number][] {
  return m.iam && m.iam.length >= 3 ? sorted(m.iam) : FRESNEL_AR;
}

/** Fraction of light that gets through the glass at an angle of incidence (degrees). */
export function iamAt(m: Pick<ModuleSpec, "iam">, deg: number) {
  return iamOf(deg, iamTable(m));
}

/** Efficiency change (%) against STC at an irradiance (W/m²). 0 at 1000 W/m² and above. */
export function relEffAt(m: Pick<ModuleSpec, "lowLight">, g: number) {
  return lowLightPct(g, m.lowLight?.length ? m.lowLight : TYPICAL_LOW_LIGHT);
}

// ---------------------------------------------------------------- one-diode model

type Diode = NonNullable<ModuleSpec["diode"]>;
interface Ref { iphRef: number; i0Ref: number; eg: number; stc: { voc: number; vmp: number; pmp: number } }
const refCache = new WeakMap<object, Ref | null>();

function solveIV(d: Diode, iph: number, i0: number, a: number, rsh: number) {
  // current at a voltage: Newton on g(I) = iph − i0(e^((V+IRs)/a) − 1) − (V+IRs)/rsh − I
  const iAt = (v: number) => {
    let i = iph;
    for (let k = 0; k < 40; k++) {
      const x = (v + i * d.rs) / a, e = Math.exp(Math.min(x, 700));
      const g = iph - i0 * (e - 1) - (v + i * d.rs) / rsh - i;
      const dg = -i0 * e * (d.rs / a) - d.rs / rsh - 1;
      const ni = i - g / dg;
      if (Math.abs(ni - i) < 1e-9) return ni;
      i = ni;
    }
    return i;
  };
  let voc = a * Math.log(iph / i0 + 1); // Newton on the open-circuit equation
  for (let k = 0; k < 50; k++) {
    const e = Math.exp(voc / a);
    const f = iph - i0 * (e - 1) - voc / rsh, df = -(i0 / a) * e - 1 / rsh;
    const nv = voc - f / df;
    if (Math.abs(nv - voc) < 1e-9) { voc = nv; break; }
    voc = nv;
  }
  // maximum power: golden-section search on P(V) in (0, Voc)
  let lo = 0.5 * voc, hi = voc;
  const P = (v: number) => v * iAt(v);
  const r = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - r * (hi - lo), x2 = lo + r * (hi - lo), p1 = P(x1), p2 = P(x2);
  for (let k = 0; k < 60 && hi - lo > 1e-5; k++) {
    if (p1 < p2) { lo = x1; x1 = x2; p1 = p2; x2 = lo + r * (hi - lo); p2 = P(x2); }
    else { hi = x2; x2 = x1; p2 = p1; x1 = hi - r * (hi - lo); p1 = P(x1); }
  }
  const vmp = (lo + hi) / 2;
  return { voc, vmp, pmp: P(vmp) };
}

const gam = (d: Diode, tC: number) => d.gamma + (d.muGamma ?? 0) * (tC - 25);
const rshAt = (d: Diode, g: number) => (d.rsh0 && d.rshExp !== undefined ? d.rsh + (d.rsh0 - d.rsh) * Math.exp((-d.rshExp * g) / 1000) : d.rsh);

function ref(m: ModuleSpec): Ref | null {
  if (!m.diode) return null;
  if (refCache.has(m)) return refCache.get(m)!;
  const d = m.diode;
  let out: Ref | null = null;
  try {
    const rsh = rshAt(d, 1000), a = gam(d, 25) * d.ncs * K_B * 298.15;
    const iphRef = m.isc * (1 + d.rs / rsh);
    const i0Ref = (iphRef - m.voc / rsh) / Math.expm1(m.voc / a);
    const eg = /cdte/i.test(m.tech) ? 1.5 : 1.12;
    if (i0Ref > 0 && Number.isFinite(i0Ref)) {
      const stc = solveIV(d, iphRef, i0Ref, a, rsh);
      if (stc.voc > 0 && stc.vmp > 0 && stc.pmp > 0) out = { iphRef, i0Ref, eg, stc };
    }
  } catch { out = null; }
  refCache.set(m, out);
  return out;
}

/**
 * Module Voc, Vmp and Pmp at a cell temperature and irradiance from the PAN file's one-diode model,
 * scaled so that STC gives exactly the datasheet values. null when the module has no diode model.
 */
export function diodePoint(m: ModuleSpec, cellC: number, g: number) {
  const r = ref(m);
  if (!r || g <= 0) return null;
  const d = m.diode!;
  const T = cellC + 273.15, Tr = 298.15;
  const iph = (g / 1000) * (r.iphRef + ((d.muIscMa ?? m.tkIsc * m.isc * 10) / 1000) * (cellC - 25));
  const i0 = r.i0Ref * (T / Tr) ** 3 * Math.exp((r.eg / (gam(d, cellC) * K_B)) * (1 / Tr - 1 / T));
  const p = solveIV(d, iph, i0, gam(d, cellC) * d.ncs * K_B * T, rshAt(d, g));
  return { voc: (m.voc * p.voc) / r.stc.voc, vmp: (m.vmp * p.vmp) / r.stc.vmp, pmp: (m.wp * p.pmp) / r.stc.pmp };
}

/** Low-light efficiency from the diode model at 25 °C (used to fill the table when the file has none). */
export function diodeLowLight(m: ModuleSpec): [number, number][] | null {
  if (!ref(m)) return null;
  return [800, 600, 400, 200].map((g) => [g, Math.round(((diodePoint(m, 25, g)!.pmp / ((m.wp * g) / 1000)) - 1) * 10000) / 100]);
}

// ---------------------------------------------------------------- module data the DC model needs

/** Module efficiency (%) from its power and size (the PVsyst thermal balance uses it); null when the size is unknown. */
export function moduleEtaPct(m: Pick<ModuleSpec, "wp" | "lengthMm" | "widthMm">): number | null {
  const area = (m.lengthMm * m.widthMm) / 1e6;
  const eta = area > 0 ? (m.wp / (area * 1000)) * 100 : NaN;
  return Number.isFinite(eta) && eta >= 8 && eta <= 27 ? eta : null;
}

/**
 * Is the module known to have full (uncut) cells, whose bypass strips have no parallel half? From the PAN file's cell
 * layout, else from the cell text ("72 cells"). Unknown counts as half-cut: nearly every module of today is.
 */
export function isFullCell(m: Pick<ModuleSpec, "cells" | "cellLayout">): boolean {
  if (m.cellLayout) return /full/i.test(m.cellLayout);
  if (/half|twin|cut|third|quarter|shingl/i.test(m.cells ?? "")) return false;
  const n = Number((m.cells ?? "").match(/\d+/g)?.reduce((a, b) => (Number(b) > Number(a) ? b : a), "0"));
  return n >= 36 && n <= 100;
}

/** n-type cells (TOPCon, HJT, IBC) have no boron-oxygen LID. */
export const isNType = (m: Pick<ModuleSpec, "tech">) => /topcon|hjt|hetero|n[- ]?type|\bibc\b/i.test(m.tech ?? "");

/**
 * Light-induced degradation (%) of the first months: the PAN file's value, else PVsyst's proposed 2 % for p-type
 * (PERC), 0.5 % for n-type (no B-O LID; a small UV-induced allowance).
 */
export function moduleLid(m: Pick<ModuleSpec, "lidPct" | "tech">): { pct: number; source: "pan" | "typical" } {
  if (typeof m.lidPct === "number" && Number.isFinite(m.lidPct) && m.lidPct >= 0) return { pct: m.lidPct, source: "pan" };
  return { pct: isNType(m) ? 0.5 : 2, source: "typical" };
}

/** The module's low-light table: its PAN file's, else from its diode model, else typical crystalline. */
export function lowLightTable(m: ModuleSpec): { table: [number, number][]; source: "pan" | "diode" | "typical" } {
  if (m.lowLight?.length) return { table: m.lowLight, source: "pan" };
  const d = diodeLowLight(m);
  return d ? { table: d, source: "diode" } : { table: TYPICAL_LOW_LIGHT, source: "typical" };
}

// ---------------------------------------------------------------- the array's DC side over a year

/** The site's sky on the 21st of each month at every half hour: the long-term average day and a clear day. */
export interface DesignSky {
  /** [month 0–11][half hour] */
  avg: IrradianceAt[][];
  clear: IrradianceAt[][];
}
const skyCache = new Map<string, DesignSky>();
export function designSky(ctx: { lat: number; lng: number; northOffsetDeg: number }): DesignSky {
  const key = `${ctx.lat.toFixed(4)},${ctx.lng.toFixed(4)},${(ctx.northOffsetDeg ?? 0).toFixed(2)}`;
  const hit = skyCache.get(key);
  if (hit) return hit;
  const sky: DesignSky = { avg: [], clear: [] };
  for (let mo = 1; mo <= 12; mo++) {
    sky.avg.push(irradianceTable(ctx.lat, ctx.lng, ctx.northOffsetDeg, mo));
    sky.clear.push(PROFILE_HOURS.map((h) => clearSkyAt(ctx.lat, ctx.lng, ctx.northOffsetDeg, istDate(SIM_YEAR, mo, 21, h), mo)));
  }
  if (skyCache.size > 64) skyCache.clear();
  skyCache.set(key, sky);
  return sky;
}

/** Everything the DC side depends on (the estimate's assumptions, or the chosen module and wiring). */
export interface DcParams {
  /** IAM profile [angle °, factor]. */
  iam: [number, number][];
  /** Low-light efficiency change [W/m², %]. */
  lowLight: [number, number][];
  /** Power temperature coefficient, %/°C. */
  tkPct: number;
  /** PVsyst thermal balance: absorption and module efficiency (%). */
  alpha: number;
  etaPct: number;
  lidPct: number;
  mismatchPct: number;
  /** DC wiring loss at STC (%); the energy loss follows I². */
  dcOhmicStcPct: number;
  albedo: number;
  /** Cleaned-panel soiling (%) per month. */
  soilPct: number[];
}

/** One group of panels facing the same way, with its PVsyst heat-loss factor Uc (W/m²K). */
export interface DcGroup { id?: string; normal: [number, number, number]; count: number; uc: number }

/** Levels of the DC chain: in-plane light (W/m²) up to `geff`, then power (kW per kWp). */
export const DC_LEVELS = ["glob", "thru", "geff", "ll", "temp", "lid", "mis", "dc"] as const;
export type DcLevel = (typeof DC_LEVELS)[number];
export type DcLevels = Record<DcLevel, number>;
const zero = (): DcLevels => ({ glob: 0, thru: 0, geff: 0, ll: 0, temp: 0, lid: 0, mis: 0, dc: 0 });

/** Day types of the weather mixture: 0 = long-term average day, 1 = clear day, 2 = cloudy day (CLOUDY_K × clear, no +2 °C). */
export type DayType = 0 | 1 | 2;

export interface DcRun {
  /** at[dayType][month][half hour]: the panel-weighted average of each level at that instant. */
  at: DcLevels[][][];
  /** day[dayType][month]: day sums (kWh/m² for light, kWh/kWp for power). */
  day: DcLevels[][];
  /** Clear / cloudy mixture of each month holding the average day's in-plane irradiation. */
  mix: { fc: number; wClear: number; wCloudy: number }[];
  /** Year sums on the mixture (kWh/m², kWh/kWp). */
  year: DcLevels;
  /** Cell temperature (°C) of the hottest group at the brightest noon of the average day, per month. */
  noonCellC: number[];
}

const DAYS_IN = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * The array's DC side at every half hour of the average, clear and cloudy day of each month, unshaded, for one set of
 * parameters (lib/energy/model.ts runs the same physics per panel with the ray-traced shade).
 */
export function dcRun(sky: DesignSky, groups: DcGroup[], p: DcParams): DcRun {
  const gs = groups.filter((g) => g.count > 0).map((g) => {
    const cosT = Math.max(-1, Math.min(1, g.normal[1]));
    const ang = brandemuehlAngles(Math.acos(cosT) / D2R);
    return { ...g, cosT, iamSky: iamOf(ang.sky, p.iam), iamGnd: iamOf(ang.ground, p.iam) };
  });
  const n = gs.reduce((s, g) => s + g.count, 0) || 1;
  const keepLid = 1 - p.lidPct / 100, keepMis = 1 - p.mismatchPct / 100, tk = p.tkPct / 100;
  const at: DcLevels[][][] = [[], [], []], day: DcLevels[][] = [[], [], []];
  const noonCellC: number[] = [];
  for (let mo = 0; mo < 12; mo++) {
    const keepSoil = 1 - (p.soilPct[mo] ?? 0) / 100;
    let noonPoa = 0, noonCell = 0;
    for (const t of [0, 1, 2] as DayType[]) {
      const tab = t === 0 ? sky.avg[mo] : sky.clear[mo];
      const scale = t === 2 ? CLOUDY_K : 1;
      const steps: DcLevels[] = [];
      const sum = zero();
      tab.forEach((irr, i) => {
        const s = zero();
        if (irr.up) {
          const h = PROFILE_HOURS[i];
          // the clear day is 2 °C warmer than the month's mean (clearSkyAt); the cloudy day keeps the mean
          const amb = ambientAt(t === 2 ? irr.tempC - 2 : irr.tempC, h);
          for (const g of gs) {
            const cosI = Math.max(0, g.normal[0] * irr.sun[0] + g.normal[1] * irr.sun[1] + g.normal[2] * irr.sun[2]);
            const beam = irr.dni * cosI * scale, skyL = (irr.dhi * (1 + g.cosT) / 2) * scale, gnd = (irr.ghi * p.albedo * (1 - g.cosT) / 2) * scale;
            const glob = beam + skyL + gnd;
            if (glob <= 0) continue;
            const thru = beam * iamOf(Math.acos(Math.min(1, cosI)) / D2R, p.iam) + skyL * g.iamSky + gnd * g.iamGnd;
            const geff = thru * keepSoil;
            const pLL = (geff / 1000) * (1 + lowLightPct(geff, p.lowLight) / 100);
            const tc = pvsystCellTemp(amb, glob, g.uc, { alpha: p.alpha, etaPct: p.etaPct, uv: 0 });
            const pT = Math.max(0, pLL * (1 + tk * (tc - 25)));
            const pLid = pT * keepLid, pMis = pLid * keepMis;
            const pDc = Math.max(0, pMis * (1 - (p.dcOhmicStcPct / 100) * pMis));
            const w = g.count / n;
            s.glob += glob * w; s.thru += thru * w; s.geff += geff * w;
            s.ll += pLL * w; s.temp += pT * w; s.lid += pLid * w; s.mis += pMis * w; s.dc += pDc * w;
            if (t === 0 && Math.abs(h - 12.5) < 0.6 && (glob > noonPoa + 1 || (glob > noonPoa - 1 && tc > noonCell))) { noonPoa = glob; noonCell = tc; }
          }
        }
        steps.push(s);
        for (const k of DC_LEVELS) sum[k] += (s[k] * STEP_H) / (k === "glob" || k === "thru" || k === "geff" ? 1000 : 1);
      });
      at[t].push(steps);
      day[t].push(sum);
    }
    noonCellC.push(noonCell);
  }
  const mix = day[0].map((d, mo) => {
    const m = dayMixture(d.glob, day[1][mo].glob, day[2][mo].glob);
    return { fc: m.fc, wClear: m.wClear, wCloudy: m.wCloudy };
  });
  const year = zero();
  mix.forEach((m, mo) => { for (const k of DC_LEVELS) year[k] += (m.wClear * day[1][mo][k] + m.wCloudy * day[2][mo][k]) * DAYS_IN[mo]; });
  return { at, day, mix, year, noonCellC };
}

/** DC parameters of the generation estimate's assumptions (the "base"). */
export function baseDcParams(a: {
  lowLight?: [number, number][]; tempCoeffPctPerC: number; alpha?: number; etaPct?: number; lidPct?: number; mismatchPct?: number;
  dcOhmicStcPct?: number; albedo?: number; soilingCleanPct?: number; soilingCleanMonthlyPct?: number[]; soilingDirtyPct?: number[];
}): DcParams {
  const soil = Array.from({ length: 12 }, (_, i) => {
    const c = a.soilingCleanMonthlyPct?.[i] ?? a.soilingCleanPct ?? SOILING_CLEAN_MONTHLY[i];
    const d = a.soilingDirtyPct?.[i];
    return d === undefined ? c : Math.min(c, d);
  });
  return {
    iam: FRESNEL_AR, lowLight: a.lowLight?.length ? a.lowLight : TYPICAL_LOW_LIGHT, tkPct: a.tempCoeffPctPerC ?? -0.37,
    alpha: a.alpha ?? 0.9, etaPct: a.etaPct ?? 21, lidPct: a.lidPct ?? 2, mismatchPct: a.mismatchPct ?? 2, dcOhmicStcPct: a.dcOhmicStcPct ?? 1.5,
    albedo: a.albedo ?? 0.2, soilPct: soil,
  };
}

/** The same with this module (its IAM, low light, temperature coefficient, efficiency, LID) and this DC wiring. */
export function moduleDcParams(m: ModuleSpec, base: DcParams, dcOhmicStcPct = base.dcOhmicStcPct): DcParams {
  return {
    ...base, iam: iamTable(m), lowLight: lowLightTable(m).table, tkPct: Number.isFinite(m.tkPmax) ? m.tkPmax : base.tkPct,
    etaPct: moduleEtaPct(m) ?? base.etaPct, lidPct: moduleLid(m).pct, dcOhmicStcPct,
  };
}

// ---------------------------------------------------------------- optical and low-light losses over a year

export interface ModuleLosses {
  iamPct: number;
  lowLightPct: number;
  /** Module quality (power tolerance): negative = gain. */
  qualityPct: number;
  iamSource: "pan" | "typical";
  lowLightSource: "pan" | "diode" | "typical";
  /** Light-induced degradation (%) and where it came from. */
  lidPct?: number;
  lidSource?: "pan" | "typical";
}

/** IAM, low-light and tolerance figures of a module from a DC run with its own parameters. */
export function moduleLossesFromRun(m: ModuleSpec, run: DcRun): ModuleLosses {
  const y = run.year;
  const lo = m.tolLowPct ?? 0, up = m.tolUpPct;
  const lid = moduleLid(m);
  return {
    iamPct: y.glob > 0 ? (1 - y.thru / y.glob) * 100 : 0,
    lowLightPct: y.geff > 0 ? (1 - y.ll / y.geff) * 100 : 0,
    qualityPct: up !== undefined && up > lo ? -(lo + (up - lo) / 4) : 0,
    iamSource: m.iam && m.iam.length >= 3 ? "pan" : "typical",
    lowLightSource: lowLightTable(m).source,
    lidPct: lid.pct, lidSource: lid.source,
  };
}

/**
 * Year-long losses for the array (weighted by panel count and sunlight, on the clear / cloudy day mixture):
 * reflection at the glass (IAM), lower efficiency in weak light, and the tolerance gain.
 */
export function moduleLosses(m: ModuleSpec, groups: Pick<OrientationGroup, "normal" | "tilt" | "count">[], ctx: { lat: number; lng: number; northOffsetDeg: number }, albedo = 0.2): ModuleLosses {
  const base = baseDcParams({ tempCoeffPctPerC: -0.37, albedo });
  const run = dcRun(designSky(ctx), groups.map((g) => ({ normal: g.normal, count: g.count, uc: UC_TIERS.ucLow })), moduleDcParams(m, base));
  return moduleLossesFromRun(m, run);
}
