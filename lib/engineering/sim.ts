// Time-step electrical simulation (12 representative days × half-hours) used by the design checks:
//  • module temperature (NOCT model) → temperature loss with the chosen module's own coefficient,
//  • string voltage through the day vs the inverter's start and MPPT window → energy lost to
//    late start-up / early shut-down and to running outside the MPPT range (short or long strings).
import { PROFILE_HOURS, siteClimate } from "@/lib/energy/model";
import { diodePoint } from "./module-model";
import type { InverterSpec, ModuleSpec, MpptInput } from "./types";

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export const DEFAULT_NOCT = 45;
/** Extra heating of panels flush on a roof (little air behind them). */
export const FLUSH_EXTRA_C = 8;

/** Air temperature through the day around the month's daytime mean (cool morning, warmest ~2 PM). */
export function ambientAt(dayMeanC: number, hour: number) {
  return dayMeanC - 3 + 6 * Math.max(0, Math.sin((Math.PI * (hour - 7)) / 14));
}

/** Cell temperature from the module's NOCT (800 W/m², 20 °C air, 1 m/s wind). */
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
  months: { ambC: number; cellNoonC: number; lossPct: number }[];
  annualLossPct: number; // energy-weighted, with this module
  modelLossPct: number; // what the generation estimate already assumed
  hotDay: { ambC: number; cellC: number; lossPct: number; wpAtHot: number };
  noct: number;
}

/** Temperature loss of the whole array with this module (energy weighted over the year). */
export function thermal(m: ModuleSpec, lat: number, poa: Record<string, number[][]>, counts: Record<string, number>, o: { flush?: boolean | Record<string, boolean>; maxAmbC: number }): ThermalResult {
  // one setting for the whole array, or one per panel group (tin shed vs raised structure)
  const fl = (id: string) => (typeof o.flush === "object" ? !!o.flush[id] : !!o.flush);
  const noct = m.noct ?? DEFAULT_NOCT;
  const temp = siteClimate(lat).temp;
  let wAll = 0, lossAll = 0, modelAll = 0;
  const months = temp.map((t, mo) => {
    let w = 0, loss = 0, noonCell = 0, noonPoa = 0;
    PROFILE_HOURS.forEach((h, k) => {
      for (const id in poa) {
        const g = poa[id][mo]?.[k] ?? 0, n = counts[id] ?? 0;
        if (g <= 0 || !n) continue;
        const amb = ambientAt(t, h), c = cellTemp(amb, g, noct, fl(id));
        w += g * n; loss += g * n * (-m.tkPmax / 100) * (c - 25);
        // the generation estimate uses −0.37 %/°C and a 25 °C rise at 1000 W/m² on the monthly mean
        modelAll += g * n * DAYS[mo] * 0.0037 * (t + (25 * g) / 1000 - 25);
        if (Math.abs(h - 12.5) < 0.6 && (g > noonPoa + 1 || (g > noonPoa - 1 && c > noonCell))) { noonPoa = g; noonCell = c; } // hottest panels at the brightest noon (within 1 W/m², so server and browser rounding agree)
      }
    });
    wAll += w * DAYS[mo]; lossAll += loss * DAYS[mo];
    return { ambC: Math.round(t), cellNoonC: Math.round(noonCell), lossPct: w ? (loss / w) * 100 : 0 };
  });
  // hot day: the hottest panels (flush ones when there are any)
  const anyFlush = typeof o.flush === "object" ? Object.entries(o.flush).some(([id, f]) => f && (counts[id] ?? 0) > 0) : !!o.flush;
  const hotCell = cellTemp(o.maxAmbC, 1000, noct, anyFlush);
  const hotLoss = (-m.tkPmax / 100) * (hotCell - 25) * 100;
  return {
    months, noct,
    annualLossPct: wAll ? (lossAll / wAll) * 100 : 0,
    modelLossPct: wAll ? (modelAll / wAll) * 100 : 0,
    hotDay: { ambC: o.maxAmbC, cellC: hotCell, lossPct: hotLoss, wpAtHot: m.wp * (1 - hotLoss / 100) },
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

/** Simulates one MPPT through the year. Strings in parallel share one voltage (the MPPT's). */
export function mpptVoltage(mp: MpptInput, m: ModuleSpec, inv: InverterSpec, lat: number, poa: Record<string, number[][]>, flush = false): VoltageResult {
  const strings = mp.strings.map((s) => s.segments.filter((x) => x.count > 0)).filter((s) => s.length);
  const temp = siteClimate(lat).temp, noct = m.noct ?? DEFAULT_NOCT;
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
          const c = cellTemp(ambientAt(temp[mo], h), g, noct, flush);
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
