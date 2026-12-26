// Time-step electrical simulation (12 representative days × half-hours) used by the design checks:
//  • module temperature (PVsyst thermal model, Uc by mounting) → temperature loss with the chosen module's own
//    coefficient, against what the generation estimate assumed on the same sky (the NOCT model is kept for
//    comparison and for the hot-day string voltages only),
//  • string voltage through the day vs the inverter's start and MPPT window → energy lost to
//    late start-up / early shut-down and to running outside the MPPT range (short or long strings).
import { DC_PER_AC_REV4, DEFAULT_ASSUMPTIONS, PROFILE_HOURS, siteClimate, STEP_H, type EnergyAssumptions, type EnergyEstimate } from "@/lib/energy/model";
import {
  ambientAt, cellTemp as pvsystCellTemp, chainFactor, chainFromValues, CLOUDY_K, dayMixture, inverterStep, ohmicAfter, UC_TIERS,
  type LossKey, type LossStep,
} from "@/lib/energy/losschain";
import { factorAt, type DayFactors } from "@/lib/energy/shadeloss";
import { diodePoint, moduleEtaPct, type DcLevel, type DcRun } from "./module-model";
import type { InverterSpec, ModuleSpec, MpptInput } from "./types";

/** Air temperature through the day (one source: lib/energy/losschain). */
export { ambientAt };

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export const DEFAULT_NOCT = 45;
/** Extra heating of panels flush on a roof (little air behind them), NOCT model. */
export const FLUSH_EXTRA_C = 8;

/** Cell temperature from the module's NOCT (800 W/m², 20 °C air, 1 m/s wind). For comparison and hot-day voltages only. */
export function cellTemp(ambC: number, poa: number, noct = DEFAULT_NOCT, flush = false) {
  return ambC + ((noct - 20) / 800) * poa + (flush ? (FLUSH_EXTRA_C * poa) / 1000 : 0);
}

const tkVmp = (m: ModuleSpec) => m.tkPmax - m.tkIsc;
/** Module Vmp / Voc at a cell temperature and irradiance (log irradiance dependence). */
export function moduleV(m: ModuleSpec, cellC: number, poa: number) {
  // with a PAN file's one-diode model the voltages come from the model itself
  const dp = m.diode ? diodePoint(m, cellC, Math.max(poa, 20)) : null;
  if (dp) return { vmp: dp.vmp, voc: dp.voc };
  const g = Math.max(poa, 20) / 1000;
  return {
    vmp: m.vmp * (1 + (tkVmp(m) / 100) * (cellC - 25)) * (1 + 0.04 * Math.log(g)),
    voc: m.voc * (1 + (m.tkVoc / 100) * (cellC - 25)) * (1 + 0.025 * Math.log(g)),
  };
}

export interface ThermalResult {
  /** Per month: daytime air (°C), cell temperature at the brightest noon of the average day, temperature loss (%). */
  months: { ambC: number; cellNoonC: number; lossPct: number }[];
  /** Year temperature loss (%) with this module and mounting: PVsyst thermal model, energy weighted on the day mixture. */
  annualLossPct: number;
  /** The same with the generation estimate's own assumptions (−0.37 %/°C, Uc by the measured height), on the same sky. */
  modelLossPct: number;
  hotDay: { ambC: number; cellC: number; lossPct: number; wpAtHot: number };
  noct: number;
  /** Year loss with the NOCT model, for comparison only. */
  noctLossPct?: number;
  /** PVsyst heat-loss factor Uc (W/m²K) of each panel group with this design's mounting, and what the estimate used. */
  uc?: Record<string, number>;
  ucModel?: Record<string, number>;
}

/** Temperature loss of the whole array (energy weighted over the year), from DC runs with this module (`design`) and the estimate's assumptions (`base`). */
export function thermal(m: ModuleSpec, o: {
  lat: number; design: DcRun; base: DcRun; maxAmbC: number;
  uc: Record<string, number>; ucModel: Record<string, number>; counts: Record<string, number>;
  /** Unshaded average-day POA per group (for the NOCT comparison). */
  poa?: Record<string, number[][]>; flush?: Record<string, boolean>; alpha?: number;
}): ThermalResult {
  const noct = m.noct ?? DEFAULT_NOCT;
  const temp = siteClimate(o.lat).temp;
  const loss = (r: DcRun, mo?: number) => {
    let ll = 0, t = 0;
    for (let k = 0; k < 12; k++) {
      if (mo !== undefined && k !== mo) continue;
      const w = r.mix[k];
      ll += (w.wClear * r.day[1][k].ll + w.wCloudy * r.day[2][k].ll) * DAYS[k];
      t += (w.wClear * r.day[1][k].temp + w.wCloudy * r.day[2][k].temp) * DAYS[k];
    }
    return ll > 0 ? (1 - t / ll) * 100 : 0;
  };
  // NOCT model on the average day, for comparison
  let wAll = 0, lossAll = 0;
  if (o.poa) temp.forEach((t, mo) => PROFILE_HOURS.forEach((h, k) => {
    for (const id in o.poa) {
      const g = o.poa[id][mo]?.[k] ?? 0, n = o.counts[id] ?? 0;
      if (g <= 0 || !n) continue;
      const c = cellTemp(ambientAt(t, h), g, noct, !!o.flush?.[id]);
      wAll += g * n * DAYS[mo]; lossAll += g * n * DAYS[mo] * (-m.tkPmax / 100) * (c - 25);
    }
  }));
  // hot day: the hottest panels (lowest Uc among the groups with panels)
  const used = Object.entries(o.uc).filter(([id]) => (o.counts[id] ?? 0) > 0).map(([, u]) => u);
  const ucHot = used.length ? Math.min(...used) : UC_TIERS.ucLow;
  const hotCell = pvsystCellTemp(o.maxAmbC, 1000, ucHot, { alpha: o.alpha ?? 0.9, etaPct: moduleEtaPct(m) ?? 21, uv: 0 });
  const hotLoss = (-m.tkPmax / 100) * (hotCell - 25) * 100;
  return {
    months: temp.map((t, mo) => ({ ambC: Math.round(t), cellNoonC: Math.round(o.design.noonCellC[mo] ?? 0), lossPct: loss(o.design, mo) })),
    noct,
    annualLossPct: loss(o.design),
    modelLossPct: loss(o.base),
    hotDay: { ambC: o.maxAmbC, cellC: hotCell, lossPct: hotLoss, wpAtHot: m.wp * (1 - hotLoss / 100) },
    ...(o.poa ? { noctLossPct: wAll ? (lossAll / wAll) * 100 : 0 } : {}),
    uc: o.uc, ucModel: o.ucModel,
  };
}

/** Nominal DC voltage of an inverter (datasheet value, else typical for its class). */
export const nominalDcV = (inv: InverterSpec) => inv.nomDcV ?? Math.min(inv.mpptMaxV * 0.8, Math.max(inv.mpptMinV * 2, inv.phase === 1 ? 360 : 600));
/** Extra conversion loss when the string voltage is far below the inverter's nominal voltage (typical efficiency curves). */
const LOW_V_EFF_LOSS = 2.5;

export interface VoltageResult {
  lossPct: number; // energy lost to start-up, MPPT-window limits and low-voltage efficiency
  startLossPct: number;
  windowLossPct: number;
  effLossPct: number; // lower inverter efficiency at low string voltage
  /** December morning: first half-hour with output, with and without the voltage limit (hours). */
  winterStart: { actual: number | null; ideal: number | null };
  summerStop: { actual: number | null; ideal: number | null };
  minVmp: number; // lowest operating string voltage while producing (V)
}

/**
 * Simulates one MPPT through the year. Strings in parallel share one voltage (the MPPT's). Cell temperatures follow
 * the PVsyst thermal model with heat-loss factor `uc` (W/m²K); `true` / `false` stand for flush (Uc 20) / a low rack (Uc 25).
 */
export function mpptVoltage(mp: MpptInput, m: ModuleSpec, inv: InverterSpec, lat: number, poa: Record<string, number[][]>, uc: number | boolean = false): VoltageResult {
  const strings = mp.strings.map((s) => s.segments.filter((x) => x.count > 0)).filter((s) => s.length);
  const temp = siteClimate(lat).temp;
  const u = typeof uc === "number" ? uc : uc ? UC_TIERS.ucFlush : UC_TIERS.ucLow;
  const eta = moduleEtaPct(m) ?? 21;
  let ideal = 0, lostStart = 0, lostWin = 0, lostEff = 0, minVmp = Infinity;
  const vNom = nominalDcV(inv);
  const res: VoltageResult = { lossPct: 0, startLossPct: 0, windowLossPct: 0, effLossPct: 0, winterStart: { actual: null, ideal: null }, summerStop: { actual: null, ideal: null }, minVmp: 0 };
  if (!strings.length) return res;
  for (let mo = 0; mo < 12; mo++) {
    let started = false;
    PROFILE_HOURS.forEach((h, k) => {
      // power (relative: W/m² × panels) and voltages of each string
      let p = 0, vmpMin = Infinity, vocMax = 0;
      for (const s of strings) {
        let v = 0, vo = 0;
        for (const seg of s) {
          const g = poa[seg.group]?.[mo]?.[k] ?? 0;
          p += g * seg.count;
          const c = pvsystCellTemp(ambientAt(temp[mo], h), g, u, { etaPct: eta });
          const mv = moduleV(m, c, g);
          if (g > 5) { v += mv.vmp * seg.count; vo += mv.voc * seg.count; }
        }
        vmpMin = Math.min(vmpMin, v); vocMax = Math.max(vocMax, vo);
      }
      if (p <= 0) return;
      ideal += p * DAYS[mo];
      if (mo === 11 && res.winterStart.ideal === null) res.winterStart.ideal = h;
      if (mo === 5) res.summerStop.ideal = h;
      // the inverter wakes up once the open-circuit voltage passes its start voltage (and stays on)
      if (!started && vocMax >= inv.startV) started = true;
      if (!started || vocMax < inv.mpptMinV * 0.98) { lostStart += p * DAYS[mo]; return; }
      if (mo === 11 && res.winterStart.actual === null) res.winterStart.actual = h;
      if (mo === 5) res.summerStop.actual = h;
      minVmp = Math.min(minVmp, vmpMin);
      let f = 1;
      if (vmpMin < inv.mpptMinV) f = vocMax <= inv.mpptMinV ? 0 : 1 - (inv.mpptMinV - vmpMin) / (vocMax - vmpMin); // pushed up the I-V curve
      else if (vmpMin > inv.mpptMaxV) f = inv.mpptMaxV / vmpMin; // held below Vmp
      lostWin += p * (1 - Math.max(0, f)) * DAYS[mo];
      const vOp = Math.min(Math.max(vmpMin, inv.mpptMinV), inv.mpptMaxV);
      lostEff += p * Math.max(0, f) * DAYS[mo] * (LOW_V_EFF_LOSS / 100) * Math.min(1, Math.max(0, (vNom - vOp) / Math.max(1, vNom - inv.mpptMinV)));
    });
  }
  res.startLossPct = ideal ? (lostStart / ideal) * 100 : 0;
  res.windowLossPct = ideal ? (lostWin / ideal) * 100 : 0;
  res.effLossPct = ideal ? (lostEff / ideal) * 100 : 0;
  res.lossPct = res.startLossPct + res.windowLossPct + res.effLossPct;
  res.minVmp = Number.isFinite(minVmp) ? minVmp : 0;
  return res;
}

export const fmtHour = (h: number | null) => {
  if (h === null) return "–";
  const hh = Math.floor(h), mm = Math.round((h - hh) * 60);
  return `${hh > 12 ? hh - 12 : hh}:${String(mm).padStart(2, "0")} ${hh >= 12 ? "PM" : "AM"}`;
};

// ---------------------------------------------------------------- the design's yield (PVsyst chain, design side)

/** DC-side steps where the design's module and wiring replace the estimate's assumptions (as a ratio on the same sky). */
export const RATIO_STEPS = ["iam", "irrLevel", "temperature", "lid", "dcOhmic"] as const;
export type RatioStep = (typeof RATIO_STEPS)[number];
const STEP_LEVELS: Record<RatioStep, [DcLevel, DcLevel]> = {
  iam: ["glob", "thru"], irrLevel: ["geff", "ll"], temperature: ["ll", "temp"], lid: ["temp", "lid"], dcOhmic: ["mis", "dc"],
};

/**
 * Everything about a design that changes the estimate's energy, independent of the estimate itself, so the same design
 * can be applied to any (re-processed) estimate.
 */
export interface DesignYieldModel {
  /** ratio[step][dayType][month][half hour]: design ÷ estimate assumptions of that step's factor on the same unshaded sky. */
  ratio: Record<RatioStep, number[][][]>;
  /** DC power (kW/kWp) with the estimate's assumptions on the unshaded sky [dayType][month][half hour], for estimates without stored DC profiles. */
  baseDc: number[][][];
  /** Design-only factors (%): bifacial rear gain, string effect of shade, module quality (negative = gain), mismatch between strings / orientations, voltage window. */
  bifacialPct: number;
  /** Designs saved before `shadeK`, on estimates without the string effect: one yearly figure. */
  shadeElecPct: number;
  /** Effect of the shade on this design's own strings, half hour by half hour; takes the place of the estimate's usual stringing. */
  shadeK?: DayFactors;
  qualityPct: number;
  mismatchStringsPct: number;
  voltagePct: number;
  inverter: {
    curve: [number, number][];
    from: "ond" | "euro" | "max";
    euroPct: number;
    /** Rated AC output of one inverter (kW). */
    acKw: number;
    /** PV power (kWp) on each inverter. */
    kwp: number[];
    /** DC power an inverter needs before it feeds anything (W); night consumption (W per inverter). */
    thresholdW: number;
    nightLossW: number;
    /** AC wiring loss (%) at the inverter's rated output (I² law). */
    acOhmicNomPct: number;
  };
  /** Notes and source tags for the design rows of the chain. */
  notes: Partial<Record<LossKey, string>>;
  sources: Partial<Record<LossKey, LossStep["source"]>>;
}

/** Day-by-day factor of each ratio step: design run vs base run (both from dcRun on the same sky). */
export function stepRatios(design: DcRun, base: DcRun): Record<RatioStep, number[][][]> {
  const out = {} as Record<RatioStep, number[][][]>;
  for (const s of RATIO_STEPS) {
    const [from, to] = STEP_LEVELS[s];
    out[s] = design.at.map((days, t) => days.map((steps, mo) => steps.map((d, i) => {
      const b = base.at[t][mo][i];
      if (!(d[from] > 0 && b[from] > 0 && b[to] > 0)) return 1;
      const r = (d[to] / d[from]) / (b[to] / b[from]);
      return Number.isFinite(r) ? Math.round(r * 1e5) / 1e5 : 1;
    })));
  }
  return out;
}

export interface DesignYield {
  /** Design loss chain from GlobHor to E_Grid (per kWp of the design, per year); every step once. */
  chain: LossStep[];
  /** E_Grid = P50 (kWh per kWp a year) and the array energy at MPP. */
  p50: number;
  eArray: number;
  /** Performance ratio: E_Grid ÷ (GlobInc before shading × 1 kWp); null without the estimate's chain. */
  pr: number | null;
  /** Month by month, kWh per kWp. */
  months: { month: number; days: number; eArray: number; eGrid: number; /** This design's string effect of shade ÷ the estimate's. */ shade: number }[];
  /** Average-day / clear-day AC power (before unavailability) and average-day DC power, kW per kWp, [month][half hour]. */
  profile: number[][];
  profileClear: number[][];
  profileDc: number[][];
  /** Clipping on clear days only (% of the inverter's output). */
  clipSunnyPct: number;
}

const DAYS_M = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r1 = (x: number) => Math.round(x * 10) / 10;

/** Revision-4 assumptions of an estimate (missing fields from the defaults). */
export function estimateAssumptions(e: Pick<EnergyEstimate, "assumptions"> | null | undefined): EnergyAssumptions {
  const out = { ...DEFAULT_ASSUMPTIONS } as EnergyAssumptions;
  const a = e?.assumptions as Partial<EnergyAssumptions> | undefined;
  if (a) for (const [k, v] of Object.entries(a)) if (v !== undefined && v !== null) (out as unknown as Record<string, unknown>)[k] = v;
  return out;
}

const DESIGN_META: Partial<Record<LossKey, { source: LossStep["source"]; note: string }>> = {
  eArray: { source: "design", note: "Array energy of this design at MPP" },
  eGrid: { source: "design", note: "Expected, average year (P50), with this design's module, strings and inverter" },
};

/**
 * The design's year on a stored estimate: the estimate's DC power of each half hour on its clear and cloudy days (with
 * the ray-traced shade), times this design's DC ratios, then this design's inverter(s) — efficiency curve, clipping,
 * voltage window, power threshold, night consumption —, AC wiring and the estimate's unavailability, once each.
 * Null when the design has no PV connected.
 */
export function designYield(e: EnergyEstimate, m: DesignYieldModel): DesignYield | null {
  const inv = m.inverter;
  const kwpTot = inv.kwp.reduce((s, k) => s + Math.max(0, k), 0);
  if (!(kwpTot > 0) || !(inv.acKw > 0) || !e?.months?.length) return null;
  const a = estimateAssumptions(e);
  const unav = 1 - (a.unavailabilityPct ?? 0) / 100;
  const units = inv.kwp.filter((k) => k > 0).map((k) => ({ share: k / kwpTot, acNom: inv.acKw / k, kwp: k }));
  // The string effect of shade: this design's factor in place of the one the estimate holds (none in older estimates).
  // The single yearly figure is used only when neither has the half-hourly factors.
  const has = !!(m.shadeK || e.series), elecPct = has ? 0 : m.shadeElecPct;
  const ke = (t: number, mo: number, i: number) => {
    if (!m.shadeK) return 1;
    const sky = t === 1 ? "clear" : "cloudy", b = factorAt(e.series?.k, sky, mo, i);
    return b > 0 ? factorAt(m.shadeK, sky, mo, i) / b : 1;
  };
  const S = (1 + m.bifacialPct / 100) * (1 - elecPct / 100) * (1 - m.qualityPct / 100) * (1 - m.mismatchStringsPct / 100);
  const v = 1 - m.voltagePct / 100;
  const cum = new Array(RATIO_STEPS.length + 1).fill(0); // Σ base DC × cumulative ratio after each step
  let sumK0 = 0, sumK1 = 0; // DC before and after this design's string effect
  let Ein = 0, Eout = 0, Epac = 0, Ethr = 0, Eac = 0, Enight = 0, outClear = 0, pacClear = 0;
  const monthE: { ein: number; eac: number; night: number; days: number; shade: number }[] = [];
  const profile: number[][] = [], profileClear: number[][] = [], profileDc: number[][] = [];
  for (let mo = 0; mo < 12; mo++) {
    const em = e.months[mo];
    const days = em?.days || DAYS_M[mo];
    const target = (em?.eArray ?? (em ? (em.clean / (unav || 1)) * DC_PER_AC_REV4 : 0)) / days;
    let clear = e.profileClearDc?.[mo], cloudy = e.profileCloudyDc?.[mo];
    if (!clear?.length) { clear = m.baseDc[1][mo]; cloudy = m.baseDc[2][mo]; }
    else if (!cloudy?.length) cloudy = clear.map((x, i) => { const c = m.baseDc[1][mo]?.[i] ?? 0; return c > 0 ? (x * (m.baseDc[2][mo]?.[i] ?? 0)) / c : x * CLOUDY_K; });
    const eC = clear.reduce((s, x) => s + x * STEP_H, 0), eK = cloudy.reduce((s, x) => s + x * STEP_H, 0);
    const mix = dayMixture(target, eC, eK);
    let ein = 0, eac = 0, on = 0, k0 = 0, k1 = 0;
    // panels in no string count in the estimate's near shading but not in the design's strings: when the most shaded ones
    // are left out this can only bring back what shade took, never more than the month without shade
    let cap = 1;
    if (m.shadeK && em && em.clean > 0) {
      let a0 = 0, a1 = 0;
      ([[1, clear, mix.wClear], [2, cloudy, mix.wCloudy]] as const).forEach(([t, arr, w]) => arr.forEach((b, i) => { a0 += (b || 0) * w; a1 += (b || 0) * w * ke(t, mo, i); }));
      const most = Math.max(1, em.noShade / em.clean);
      if (a0 > 0 && a1 / a0 > most) cap = (most * a0) / a1;
    }
    const acAt = [[], []] as number[][], dcAt = [[], []] as number[][];
    ([[1, clear, mix.wClear], [2, cloudy, mix.wCloudy]] as const).forEach(([t, arr, w], ti) => {
      const W = w * days * STEP_H;
      arr.forEach((b0, i) => {
        const b = Math.max(0, b0 || 0);
        let c = 1;
        cum[0] += b * W;
        RATIO_STEPS.forEach((s, k) => { c *= m.ratio[s][t]?.[mo]?.[i] ?? 1; cum[k + 1] += b * W * c; });
        const q = ke(t, mo, i) * cap;
        k0 += b * c * W; k1 += b * c * q * W;
        const p = b * c * q * S;
        let ac = 0, any = false;
        for (const u of units) {
          if (!(p > 0)) break;
          const st = inverterStep(p, u.acNom, inv.curve);
          const out = st.pac + st.clip;
          const below = inv.thresholdW > 0 && p * u.kwp * 1000 < inv.thresholdW;
          const kept = below ? 0 : st.pac;
          const acOut = ohmicAfter(kept, u.acNom, inv.acOhmicNomPct);
          Ein += p * W * u.share; Eout += out * W * u.share; Epac += st.pac * W * u.share; Ethr += kept * W * u.share; Eac += acOut * W * u.share;
          if (t === 1) { outClear += out * W * u.share; pacClear += st.pac * W * u.share; }
          ac += acOut * u.share;
          if (kept > 0) any = true;
        }
        ein += p * W; eac += ac * W;
        if (t === 1 && any) on++;
        acAt[ti].push(ac * v); dcAt[ti].push(p);
      });
    });
    const night = inv.nightLossW > 0 ? ((inv.nightLossW / 1000) * units.length * Math.max(0, 24 - on * STEP_H) * days) / kwpTot : 0;
    Enight += night;
    monthE.push({ ein, eac, night, days, shade: k0 > 0 ? k1 / k0 : 1 });
    sumK0 += k0; sumK1 += k1;
    profile.push(acAt[0].map((x, i) => mix.wClear * x + mix.wCloudy * (acAt[1][i] ?? 0)));
    profileClear.push(acAt[0]);
    profileDc.push(dcAt[0].map((x, i) => mix.wClear * x + mix.wCloudy * (dcAt[1][i] ?? 0)));
  }
  if (!(Ein > 0)) return null;
  const F = RATIO_STEPS.map((_, k) => (cum[k] > 0 ? cum[k + 1] / cum[k] : 1));
  const f = (s: RatioStep) => F[RATIO_STEPS.indexOf(s)];
  const F2 = sumK0 > 0 ? sumK1 / sumK0 : 1;
  const bc = e.lossChain ?? [];
  const row = (k: LossKey) => bc.find((x) => x.key === k);
  const fb = (k: LossKey) => { const x = row(k); return x ? chainFactor(x) : 1; };
  const values: Partial<Record<LossKey, number>> = {};
  let x: number;
  const hasChain = !!(row("globInc") && row("eArray"));
  if (hasChain) {
    if (row("globHor")) values.globHor = row("globHor")!.value;
    x = values.globInc = row("globInc")!.value;
    x = values.farShade = x * fb("farShade");
    x = values.nearShade = x * fb("nearShade");
    x = values.iam = x * fb("iam") * f("iam");
    x = values.soiling = x * fb("soiling");
    x = values.bifacial = x * (1 + m.bifacialPct / 100);
    values.globEff = x;
    x = values.irrLevel = x * fb("irrLevel") * f("irrLevel");
    x = values.temperature = x * fb("temperature") * f("temperature");
    x = values.spectral = x * fb("spectral");
    x = values.shadeElec = x * fb("shadeElec") * F2 * (1 - elecPct / 100);
    x = values.quality = x * (1 - m.qualityPct / 100);
    x = values.lid = x * fb("lid") * f("lid");
    x = values.mismatch = x * fb("mismatch");
    x = values.mismatchStrings = x * (1 - m.mismatchStringsPct / 100);
    x = values.dcOhmic = x * fb("dcOhmic") * f("dcOhmic");
  } else {
    // no stored chain: the array energy is the estimate's, with this design's ratios
    const eArr = e.months.reduce((s, mm) => s + (mm.eArray ?? (mm.clean / (unav || 1)) * DC_PER_AC_REV4), 0);
    x = eArr * (cum[0] > 0 ? cum[RATIO_STEPS.length] / cum[0] : 1) * F2 * S;
  }
  values.eArray = x;
  const norm = x / Ein;
  values.invEff = Eout * norm;
  values.invClip = Epac * norm;
  values.invVoltage = Epac * v * norm;
  values.invThreshold = Ethr * v * norm;
  values.invNight = (Ethr * v - Enight) * norm;
  values.acOhmic = (Eac * v - Enight) * norm;
  values.unavailability = values.eGrid = values.acOhmic * unav;
  const meta: NonNullable<Parameters<typeof chainFromValues>[1]> = {};
  for (const k of Object.keys(values) as LossKey[]) {
    const base = row(k);
    const note = m.notes[k] ?? DESIGN_META[k]?.note ?? base?.note;
    const source = m.sources[k] ?? DESIGN_META[k]?.source ?? base?.source;
    meta[k] = { ...(source ? { source } : {}), ...(note ? { note } : {}) };
  }
  const chain = chainFromValues(values, meta);
  const p50 = values.eGrid!;
  const globInc = values.globInc;
  return {
    chain, p50, eArray: x,
    pr: globInc && globInc > 0 ? Math.round((p50 / globInc) * 1000) / 1000 : null,
    months: monthE.map((mm, i) => ({ month: i + 1, days: mm.days, eArray: r1(mm.ein * norm), eGrid: r1((mm.eac * v - mm.night) * norm * unav), shade: mm.shade })),
    profile: profile.map((rw) => rw.map((p) => r3(p * norm))),
    profileClear: profileClear.map((rw) => rw.map((p) => r3(p * norm))),
    profileDc: profileDc.map((rw) => rw.map((p) => r3(p * norm))),
    clipSunnyPct: outClear > 0 ? ((outClear - pacClear) / outClear) * 100 : 0,
  };
}
