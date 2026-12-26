// What shade costs in power: the electrical effect of shade on strings of panels.
//
// Panels in a string are in series and carry one current. The estimate's near-shading step takes away the light a shadow
// blocks (beam × shaded area); a thin shadow blocks little light but can hold back the current of a whole string. This
// file works out that second part, half hour by half hour, and gives it as a factor on the power after near shading, so
//   light lost (near shading)  ×  electrical factor  =  power of the string as wired,  each counted once.
//
// The model (comparable with PVsyst's "electrical loss according to module strings", without a safety factor):
//  • Every panel has three bypass-diode strips. A strip's current follows its light: sky and ground light of the panel
//    plus the beam that reaches its most shaded cell (cells in series; the two halves of a half-cut panel in parallel,
//    lib/scene/sections.ts). Sky light is taken as equal over a string: small differences there are not a mismatch.
//    Modules are taken as half-cut; a design whose module is known to have full cells (one half, not two in parallel)
//    uses the darker half of each strip.
//  • Every strip has a typical crystalline I-V curve (one diode, Imp/Isc 0.945, fill factor about 0.79, warm cells); a
//    strip that cannot carry the string's current is passed by its bypass diode (0.5 V lost). So a slightly dimmed cell
//    costs little and a dark one costs its strip or holds back the string, whichever loses less.
//  • Strings in parallel on one MPPT share its voltage. The inverter works at the best point of the whole curve; a real
//    one can stay at a lower local maximum for a while (not added here, only mentioned in the texts).
//  • Clear days and cloudy days are worked out apart (the effect is not linear): the month's clear-day share and its
//    direct / sky light split are the estimate's own; on cloudy days nearly all light comes from the whole sky, so a
//    shadow costs little then.
//  • Several moments per half hour, spread over the month and the half hour (SHADE_MOMENTS): a thin shadow walks over a
//    panel within minutes.
// Everything is a ratio against the same string without shade, so a design without shade gets exactly 1.
// Isomorphic (no three.js / DOM).
import { clearSkyAt, irradianceTable, PROFILE_HOURS, STEP_H, type EnergyEstimate, type IrradianceAt } from "./model";
import { agingTable, brandemuehlAngles, chainFromValues, CLOUDY_K, dayMixture, iam, LOSS_ORDER, p90Factor, pxx, type LossKey } from "./losschain";
import { istDate } from "@/lib/time";
import { SIM_YEAR } from "@/lib/scene/sun";

const D2R = Math.PI / 180;
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const NH = PROFILE_HOURS.length;
const ALBEDO = 0.2;

// ---------------------------------------------------------------- shade through the year

/** Moments [day of month, minutes from the half hour] that stand for one half hour of a month, by how many are taken. */
export const SHADE_MOMENTS: Record<number, [number, number][]> = {
  1: [[21, 0]],
  2: [[9, -7.5], [23, 7.5]],
  4: [[4, -11.25], [12, 3.75], [19, -3.75], [27, 11.25]],
  8: [[3, -13.125], [7, 1.875], [10, -5.625], [14, 9.375], [18, -9.375], [21, 5.625], [25, -1.875], [29, 13.125]],
};

/** Shade of every panel at every moment of the year: the share of glass without direct sun and the current each bypass strip loses. */
export class YearShade {
  /** [panel][month][half hour][moment] × (f, q1, q2, q3, u); u = how much more the strips lose without two parallel halves (sections.ts) */
  readonly data: Float32Array;
  constructor(readonly panels: number, readonly moments: number) {
    this.data = new Float32Array(panels * 12 * NH * moments * 5);
  }
  /** Where a panel's five numbers are. */
  at(panel: number, month0: number, h: number, k: number) {
    return (((panel * 12 + month0) * NH + h) * this.moments + k) * 5;
  }
  set(panel: number, month0: number, h: number, k: number, f: number, q: ArrayLike<number>, u = 0) {
    const o = this.at(panel, month0, h, k);
    this.data[o] = f; this.data[o + 1] = q[0]; this.data[o + 2] = q[1]; this.data[o + 3] = q[2]; this.data[o + 4] = u;
  }
  /** Average share of the glass without direct sun over a half hour's moments. */
  area(panel: number, month0: number, h: number) {
    let s = 0;
    for (let k = 0; k < this.moments; k++) s += this.data[this.at(panel, month0, h, k)];
    return s / this.moments;
  }

  /**
   * One panel's year as text for panels.json: runs of moments with shade, "start:values", joined by ",". Six characters
   * a moment: the area in 1/1295 (two base-36 digits), each strip and `u` in 1/35.
   */
  encode(panel: number): string {
    const n = 12 * NH * this.moments, base = panel * n * 5, out: string[] = [];
    let run = "", start = 0;
    for (let i = 0; i <= n; i++) {
      const o = base + i * 5;
      const f = i < n ? Math.round(this.data[o] * 1295) : 0;
      const q = i < n ? [1, 2, 3].map((k) => Math.round(this.data[o + k] * 35)) : [0, 0, 0];
      if (f || q[0] || q[1] || q[2]) {
        if (!run) start = i;
        run += f.toString(36).padStart(2, "0") + q.map((x) => x.toString(36)).join("") + Math.round(this.data[o + 4] * 35).toString(36);
      } else if (run) { out.push(`${start.toString(36)}:${run}`); run = ""; }
    }
    return out.join(",");
  }
  private decode(panel: number, text: string) {
    const n = 12 * NH * this.moments, base = panel * n * 5;
    if (text) for (const part of text.split(",")) {
      const [s, v] = part.split(":");
      let o = base + parseInt(s, 36) * 5;
      for (let i = 0; v && i + 6 <= v.length && o < base + n * 5; i += 6, o += 5) {
        this.data[o] = parseInt(v.slice(i, i + 2), 36) / 1295;
        for (let k = 0; k < 4; k++) this.data[o + 1 + k] = parseInt(v[i + 2 + k], 36) / 35;
      }
    }
  }
  /** From panels.json entries; null when they carry no shade by moments (processed before it existed). */
  static read(panels: { shade?: string }[], moments: number | undefined): YearShade | null {
    if (!moments || !SHADE_MOMENTS[moments] || !panels.length || !panels.every((p) => typeof p.shade === "string")) return null;
    const y = new YearShade(panels.length, moments);
    panels.forEach((p, i) => y.decode(i, p.shade!));
    return y;
  }
  /**
   * From the older bypass codes of panels.json (three digits 0–4 for the 21st of each month at every half hour, from 64
   * points per panel), or null. The area is not in the codes: it is taken as `areaOf` × the codes' average, where
   * `areaOf(month)` makes the month's light loss that of the stored estimate (1 when not given).
   */
  static fromCodes(panels: { bypass?: string }[], areaOf: (month0: number) => number = () => 1): YearShade | null {
    const n = 12 * NH * 3;
    if (!panels.length || !panels.every((p) => (p.bypass?.length ?? 0) >= n)) return null;
    const y = new YearShade(panels.length, 1);
    panels.forEach((p, i) => {
      for (let m = 0; m < 12; m++) for (let h = 0; h < NH; h++) {
        const k = (m * NH + h) * 3, q = [0, 1, 2].map((s) => Math.min(4, Number(p.bypass![k + s]) || 0) / 4);
        y.set(i, m, h, 0, Math.min(1, ((q[0] + q[1] + q[2]) / 3) * areaOf(m)), q);
      }
    });
    return y;
  }
}

/** The moment (IST) of a month's half hour. */
export function shadeMoment(month: number, h: number, moments: number, k: number) {
  const [day, min] = SHADE_MOMENTS[moments][k];
  return istDate(SIM_YEAR, month, Math.min(day, DAYS[month - 1]), PROFILE_HOURS[h] + min / 60);
}

// ---------------------------------------------------------------- one strip, one string, one MPPT

/** A bypass strip's I-V curve in its own units (Isc = 1, Voc = 1 in full sun): thermal voltage, series resistance, bypass diode. */
const VT = 0.043, RS = 0.045, VB = 0.03;
const I0 = 1 / (Math.exp(1 / VT) - 1);
/** Voltage of a strip lit with `c` (1 = full sun) carrying current `i`. */
const stripV = (c: number, i: number) => (i >= c ? -VB : Math.max(-VB, VT * Math.log(1 + (c - i) / I0) - i * RS));
/** Currents tried below each light level, as shares of it: up to just before the strips of that level are switched out. */
const TRY = [0.88, 0.905, 0.925, 0.94, 0.955, 0.97, 0.98, 0.99, 0.996];

/** Power of one evenly lit strip at its best point. */
function evenP(c: number) {
  if (!(c > 1e-4)) return 0;
  let best = 0;
  for (const t of TRY) best = Math.max(best, c * t * stripV(c, c * t));
  return best;
}
const EVEN = Array.from({ length: 257 }, (_, k) => evenP((k / 256) * 1.6));
/** Same from a table (light up to 1.6 suns). */
function even(c: number) {
  const x = Math.min(255.999, Math.max(0, (c / 1.6) * 256)), k = Math.floor(x);
  return EVEN[k] + (EVEN[k + 1] - EVEN[k]) * (x - k);
}

/** The curve of one string: strips by light level (level, how many) → voltage at the currents worth trying. */
function stringCurve(levels: [number, number][]): { i: number; v: number }[] {
  const ls = levels.filter((l) => l[0] > 1e-4).sort((a, b) => a[0] - b[0]);
  const out: { i: number; v: number }[] = [];
  let below = 0;
  for (const [c] of ls) {
    for (const t of TRY) {
      const i = c * t;
      if (i <= below) continue;
      let v = 0;
      for (const [c2, n] of levels) v += n * stripV(c2, i);
      out.push({ i, v });
    }
    below = c;
  }
  return out;
}

/** The whole curve of one string from no current up, close enough to read the current at any voltage by a straight line. */
function fullCurve(levels: [number, number][]): { i: number; v: number }[] {
  const at: number[] = [0];
  let below = 0;
  for (const [c] of levels.filter((l) => l[0] > 1e-4).sort((a, b) => a[0] - b[0])) {
    // flat stretch above the step of the level below, then the bend and the step itself (its last 0.4 % is a cliff)
    if (c * TRY[0] > below) for (const t of [0.4, 0.7, 0.88]) at.push(below + (c * TRY[0] - below) * t);
    for (const t of TRY) if (c * t > below) at.push(c * t);
    at.push(c);
    below = c;
  }
  return at.map((i) => ({ i, v: levels.reduce((v, [c, n]) => v + n * stripV(c, i), 0) }));
}

/** Best power of strings in parallel on one MPPT (one common voltage), each given by its strips' light levels. */
export function mpptPower(strings: [number, number][][]): number {
  if (strings.length === 1) return stringCurve(strings[0]).reduce((b, p) => Math.max(b, p.i * p.v), 0);
  const curves = strings.map(fullCurve);
  // current of a string at a voltage: its voltage falls as the current rises; above its open-circuit voltage it gives none
  const at = (c: { i: number; v: number }[], v: number) => {
    if (v >= c[0].v) return 0;
    let lo = 0, hi = c.length - 1;
    if (v <= c[hi].v) return c[hi].i;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m].v >= v) lo = m; else hi = m; }
    return c[lo].i + ((c[hi].i - c[lo].i) * (c[lo].v - v)) / (c[lo].v - c[hi].v);
  };
  let best = 0;
  for (const c of curves) for (const p of c) if (p.v > 0) best = Math.max(best, p.v * curves.reduce((s, x) => s + (x === c ? p.i : at(x, p.v)), 0));
  return best;
}

const levelsOf = (caps: number[]): [number, number][] => {
  const m = new Map<number, number>();
  for (const c of caps) { const r = Math.round(c * 500) / 500; m.set(r, (m.get(r) ?? 0) + 1); }
  return [...m];
};

// ---------------------------------------------------------------- the year

export interface ShadePanel {
  normal: ArrayLike<number>;
  /** Share of the panel's sky the model hides, 0..1. */
  skyShade?: number;
}

interface MonthSky { clear: IrradianceAt[]; cloudy: IrradianceAt[]; wClear: number; wCloudy: number }

/**
 * The month as clear and cloudy days that together hold its sunshine and its direct / sky split: a cloudy day is 0.3 ×
 * the clear one and as diffuse as it takes (all of it, in most months; what is left over lies on the clear days).
 */
export function monthSky(lat: number, lng: number, northOffsetDeg: number, month: number): MonthSky {
  const avg = irradianceTable(lat, lng, northOffsetDeg, month);
  const clear = PROFILE_HOURS.map((h) => clearSkyAt(lat, lng, northOffsetDeg, istDate(SIM_YEAR, month, 21, h), month));
  const sum = (t: IrradianceAt[], k: "ghi" | "dhi") => t.reduce((s, x) => s + (x.up ? x[k] : 0), 0);
  const T = sum(avg, "ghi"), Td = sum(avg, "dhi"), C = sum(clear, "ghi"), Cd = sum(clear, "dhi");
  const fc = C > 0 ? Math.min(1, Math.max(0, (T - CLOUDY_K * C) / (C - CLOUDY_K * C))) : 0;
  const eClear = fc * C, eCloudy = (1 - fc) * CLOUDY_K * C, scale = eClear + eCloudy > 0 ? T / (eClear + eCloudy) : 1;
  let dc = C > 0 ? Cd / C : 0.2, dk = 1;
  if (eCloudy * scale > 1e-6 * T) dk = Math.min(1, Math.max(dc, (Td - dc * eClear * scale) / (eCloudy * scale)));
  if (eClear > 0) dc = Math.min(1, Math.max(0, (Td - dk * eCloudy * scale) / (eClear * scale)));
  const split = (k: number, d: number) => clear.map((x): IrradianceAt => {
    if (!x.up) return x;
    const ghi = x.ghi * k, dhi = ghi * d, beamH = x.ghi - x.dhi;
    return { ...x, ghi, dhi, dni: beamH > 0 ? (x.dni * (ghi - dhi)) / beamH : 0 };
  });
  return { clear: split(1, dc), cloudy: split(CLOUDY_K, dk), wClear: fc * scale, wCloudy: (1 - fc) * scale };
}

/** Light on one panel after the glass, in suns: beam, and sky + ground (`sky0` without anything hiding the sky). */
function panelLight(n: ArrayLike<number>, irr: IrradianceAt, skyShade: number, ias: { sky: number; ground: number }) {
  const cosI = Math.max(0, n[0] * irr.sun[0] + n[1] * irr.sun[1] + n[2] * irr.sun[2]);
  const cosT = Math.max(-1, Math.min(1, n[1]));
  const beam = (irr.dni * cosI * iam(Math.acos(Math.min(1, cosI)) / D2R)) / 1000;
  const sky = ((irr.dhi * (1 + cosT)) / 2) * ias.sky / 1000, gnd = ((irr.ghi * ALBEDO * (1 - cosT)) / 2) * ias.ground / 1000;
  return { beam, dif0: sky + gnd, dif: sky * (1 - skyShade) + gnd };
}
function iamDiffuse(n: ArrayLike<number>) {
  const a = brandemuehlAngles(Math.acos(Math.max(-1, Math.min(1, n[1]))) / D2R);
  return { sky: iam(a.sky), ground: iam(a.ground) };
}

/**
 * One moment: the power of the strings against the light that is left, `k` ≤ 1, from each panel's light and shade.
 * `light` per panel (panelLight), `sh(i)` its shade [f, q1, q2, q3, u]; `fullCell`: modules without parallel halves. Returned are energies in light units: what the panels
 * would get without shade (`free`), after near shading (`area`), what the strings make of it (`string`) and what each
 * panel would make of it with its own electronics (`panel`).
 */
export function momentPower(mppts: number[][][], light: { beam: number; dif: number; dif0: number }[], sh: (i: number) => ArrayLike<number> | null,
  add: (mppt: number, string: number, e: { free: number; area: number; string: number; panel: number }) => void, fullCell = false) {
  /** Share of the beam strip k's current loses. */
  const lost = (s: ArrayLike<number>, k: number) => (fullCell ? Math.min(1, s[k] * (1 + (s[4] ?? 0))) : s[k]);
  mppts.forEach((strings, mi) => {
    const rows = strings.map((idx) => {
      let free = 0, area = 0, dif = 0, shaded = false;
      for (const i of idx) {
        const l = light[i], s = sh(i);
        free += l.beam + l.dif0; area += l.dif + l.beam * (1 - (s ? s[0] : 0)); dif += l.dif;
        if (s && l.beam > 0 && (s[1] > 0 || s[2] > 0 || s[3] > 0)) shaded = true;
      }
      return { idx, free, area, dif: idx.length ? dif / idx.length : 0, shaded };
    });
    if (!rows.some((r) => r.shaded)) { // nothing in the way of the sun: no electrical effect
      rows.forEach((r, si) => add(mi, si, { free: r.free, area: r.area, string: r.area, panel: r.area }));
      return;
    }
    // with and without the shadow, the same strings; each against the same panels evenly lit
    const lit: [number, number][][] = [], open: [number, number][][] = [];
    let evenShade = 0, evenOpen = 0;
    const own = rows.map(() => 0);
    rows.forEach((r, si) => {
      const caps: number[] = [], caps0: number[] = [];
      for (const i of r.idx) {
        const l = light[i], s = sh(i);
        const mean = r.dif + l.beam * (1 - (s ? s[0] : 0));
        evenShade += 3 * even(mean); evenOpen += 3 * even(r.dif + l.beam);
        const mine: number[] = [];
        for (let k = 1; k <= 3; k++) { const c = r.dif + l.beam * (1 - (s ? lost(s, k) : 0)); mine.push(c); caps0.push(r.dif + l.beam); }
        caps.push(...mine);
        const alone = s && (s[1] > 0 || s[2] > 0 || s[3] > 0) ? Math.min(1, mpptPower([levelsOf(mine)]) / Math.max(1e-9, 3 * even(mean))) : 1;
        own[si] += (l.dif + l.beam * (1 - (s ? s[0] : 0))) * alone;
      }
      lit.push(levelsOf(caps)); open.push(levelsOf(caps0));
    });
    const kShade = evenShade > 0 ? mpptPower(lit) / evenShade : 1, kOpen = evenOpen > 0 ? mpptPower(open) / evenOpen : 1;
    const k = kOpen > 0 ? Math.min(1, kShade / kOpen) : 1;
    rows.forEach((r, si) => add(mi, si, { free: r.free, area: r.area, string: r.area * k, panel: own[si] }));
  });
}

/** A factor per month and half hour for clear and cloudy days; a month of ones is null. */
export interface DayFactors { clear: (number[] | null)[]; cloudy: (number[] | null)[] }
export const factorAt = (k: DayFactors | null | undefined, sky: "clear" | "cloudy", month0: number, h: number) => k?.[sky]?.[month0]?.[h] ?? 1;

/** Light (after the glass, kWh/m² summed over the panels) in the steps of the shade loss. */
export interface SeriesMonth { free: number; area: number; string: number; panel: number }

export interface SeriesYear {
  /**
   * Factor on the power after near shading, [month][half hour] for a clear and for a cloudy day: strings as wired (with
   * their own near shading) ÷ all panels' near shading. 1 = no electrical effect.
   */
  k: DayFactors;
  /** Light (after the glass) of each month: without shade, after near shading, what the strings make of it, panel by panel. */
  months: SeriesMonth[];
  /** The same over the year for each string, in the order of `mppts`. */
  strings: SeriesMonth[][];
  /** Each panel's own light over the year: without shade and after near shading. */
  panels: { free: number; area: number }[];
}

/**
 * The strings' year. `mppts`: for each MPPT its strings, each a list of panel numbers. Panels in no string count only in
 * the near shading the factor is measured against (the estimate is an average over all panels).
 */
export function seriesYear(o: { lat: number; lng: number; northOffsetDeg: number; panels: ShadePanel[]; shade: YearShade; mppts: number[][][]; fullCell?: boolean }): SeriesYear {
  const { panels, shade } = o;
  const ias = panels.map((p) => iamDiffuse(p.normal));
  const zero = (): SeriesMonth => ({ free: 0, area: 0, string: 0, panel: 0 });
  const strings = o.mppts.map((m) => m.map(zero)), months: SeriesMonth[] = [];
  const k: SeriesYear["k"] = { clear: [], cloudy: [] };
  const wired = o.mppts.flat(2);
  const buf = panels.map(() => new Float32Array(5));
  const own = panels.map(() => ({ free: 0, area: 0 }));
  for (let m = 0; m < 12; m++) {
    const sky = monthSky(o.lat, o.lng, o.northOffsetDeg, m + 1);
    const mo = zero();
    for (const [name, w] of [["clear", sky.wClear], ["cloudy", sky.wCloudy]] as const) {
      const row: number[] = [];
      sky[name].forEach((irr, h) => {
        if (!irr.up || !wired.length) { row.push(1); return; }
        const light = panels.map((p, i) => panelLight(p.normal, irr, Math.min(1, Math.max(0, p.skyShade ?? 0)), ias[i]));
        let allFree = 0, allArea = 0, sFree = 0, sGot = 0;
        for (let s = 0; s < shade.moments; s++) {
          panels.forEach((_, i) => {
            const q = shade.at(i, m, h, s);
            for (let j = 0; j < 5; j++) buf[i][j] = shade.data[q + j];
            const l0 = light[i].beam + light[i].dif0, l1 = light[i].dif + light[i].beam * (1 - buf[i][0]), W = (w * DAYS[m] * STEP_H) / shade.moments;
            allFree += l0; allArea += l1; own[i].free += l0 * W; own[i].area += l1 * W;
          });
          momentPower(o.mppts, light, (i) => buf[i], (mi, si, e) => {
            const W = (w * DAYS[m] * STEP_H) / shade.moments;
            sFree += e.free; sGot += e.string;
            for (const t of [mo, strings[mi][si]]) { t.free += e.free * W; t.area += e.area * W; t.string += e.string * W; t.panel += e.panel * W; }
          }, o.fullCell);
        }
        const x = sFree > 0 && allArea > 0 ? sGot / sFree / (allArea / allFree) : 1;
        row.push(Math.round(x * 1e4) / 1e4);
      });
      k[name].push(row.every((x) => x === 1) ? null : row);
    }
    months.push(mo);
  }
  return { k, months, strings, panels: own };
}

/**
 * The electrical factor of one moment (the live view's "output at this time"): `shade[i]` = [f, q1, q2, q3, u] of each
 * panel, "average" = the clear and cloudy days of the month mixed by their sunshine.
 */
export function momentFactor(o: { lat: number; lng: number; northOffsetDeg: number; date: Date; month: number; sky: "clear" | "average"; panels: ShadePanel[]; shade: ArrayLike<number>[]; mppts: number[][][]; fullCell?: boolean }): number {
  if (!o.panels.length || o.shade.length !== o.panels.length || !o.mppts.flat(2).every((i) => i < o.panels.length)) return 1;
  if (!o.shade.some((s) => s[1] > 0 || s[2] > 0 || s[3] > 0)) return 1;
  const now = clearSkyAt(o.lat, o.lng, o.northOffsetDeg, o.date, o.month);
  if (!now.up) return 1;
  const ms = o.sky === "clear" ? null : monthSky(o.lat, o.lng, o.northOffsetDeg, o.month);
  const day = (t: IrradianceAt[], k: number, w: number) => {
    const noon = t.reduce((a, b) => (b.ghi > a.ghi ? b : a));
    const d = noon.ghi > 0 ? noon.dhi / noon.ghi : 0.2, ghi = now.ghi * k, dhi = ghi * d;
    return { irr: { ...now, ghi, dhi, dni: now.ghi > now.dhi ? (now.dni * (ghi - dhi)) / (now.ghi - now.dhi) : 0 }, w };
  };
  const skies = ms ? [day(ms.clear, 1, ms.wClear), day(ms.cloudy, CLOUDY_K, ms.wCloudy)] : [{ irr: now, w: 1 }];
  let free = 0, area = 0, sFree = 0, sGot = 0;
  for (const { irr, w } of skies) {
    const light = o.panels.map((p) => panelLight(p.normal, irr, p.skyShade ?? 0, iamDiffuse(p.normal)));
    light.forEach((l, i) => { free += (l.beam + l.dif0) * w; area += (l.dif + l.beam * (1 - o.shade[i][0])) * w; });
    momentPower(o.mppts, light, (i) => o.shade[i], (_m, _s, e) => { sFree += e.free * w; sGot += e.string * w; }, o.fullCell);
  }
  return sFree > 0 && area > 0 ? sGot / sFree / (area / free) : 1;
}

// ---------------------------------------------------------------- what goes with the estimate

/** The strings the shade loss was worked out for, with its factors (EnergyEstimate.series). */
export interface SeriesInfo {
  k: DayFactors;
  /** Panels (numbers in panels.json order) of each string of each MPPT. */
  mppts: number[][][];
  /** "typical": a usual stringing assumed before the electrical design; "design": the saved design's strings. */
  stringing: "typical" | "design";
  /** The design's module has full cells (no parallel halves). */
  fullCell?: boolean;
  /** "traced": several moments per half hour, every cell; "codes": from the older, coarser shade codes. */
  from: "traced" | "codes";
  /** "codes" only: area of each month's shade ÷ what the codes say (from the stored estimate's light loss). */
  area?: number[];
}

/** Loss (%) if every panel had its own electronics (micro-inverter / optimiser): year and months; `stringPct` = as wired, by the same sums. */
export interface PanelLevel { yearPct: number; stringPct: number; months: number[] }

/** When and where the shade falls (EnergyEstimate.shade). */
export interface ShadeFacts {
  /** Average hours a day, by month: sun on the panels, and sun with shade on at least one panel. */
  sunHours: number[];
  shadeHours: number[];
  /** Time of day (IST hours) between which shade falls, by month. */
  window: ([number, number] | null)[];
  /** Panels shade touches: number in panels.json order (from 0), hours a day in its worst month, and its own light lost to direct shade, % a year. */
  panels: { i: number; hours: number; lossPct: number }[];
  /** Panels in the model. */
  of: number;
  panelLevel?: PanelLevel;
  /** What throws the shade, most first. */
  casters?: ShadeCaster[];
}
export interface ShadeCaster {
  /** "panels" = other panels of the array, "near" = within 3 m of the array and no higher than 3 m above it, "object" = anything else. */
  kind: "panels" | "near" | "object";
  /** Name in the 3D model, when it has a telling one (team only). */
  name?: string;
  /** Distance (m) and compass bearing (°) from the middle of the panels, top above the panels (m). */
  distM: number; bearing: number; aboveM: number;
  /** Share of the direct shade, %. */
  pct: number;
}

/** Shade on at least this share of a panel counts as "shade on the panel". */
export const TOUCH = 0.005;

/** Hours, times of day and panels of the shade. */
export function shadeFacts(o: { lat: number; lng: number; northOffsetDeg: number; panels: ShadePanel[]; shade: YearShade }): ShadeFacts {
  const { shade, panels } = o;
  const sunHours: number[] = [], shadeHours: number[] = [], window: ShadeFacts["window"] = [];
  const own = panels.map(() => ({ hours: 0, free: 0, got: 0 }));
  const step = STEP_H / shade.moments;
  for (let m = 0; m < 12; m++) {
    const sky = monthSky(o.lat, o.lng, o.northOffsetDeg, m + 1);
    let sun = 0, dark = 0, from = Infinity, to = -Infinity;
    const hrs = panels.map(() => 0);
    sky.clear.forEach((irr, h) => {
      if (!irr.up) return;
      const cos = panels.map((p) => p.normal[0] * irr.sun[0] + p.normal[1] * irr.sun[1] + p.normal[2] * irr.sun[2]);
      if (!cos.some((c) => c > 0.02)) return;
      sun += STEP_H;
      let any = false;
      for (let k = 0; k < shade.moments; k++) {
        let hit = false;
        cos.forEach((c, i) => {
          if (c <= 0.02) return;
          const f = shade.data[shade.at(i, m, h, k)];
          own[i].free += irr.dni * c * DAYS[m]; own[i].got += irr.dni * c * (1 - f) * DAYS[m];
          if (f >= TOUCH) { hit = true; hrs[i] += step; }
        });
        if (hit) { dark += step; any = true; }
      }
      if (any) { from = Math.min(from, PROFILE_HOURS[h] - STEP_H / 2); to = Math.max(to, PROFILE_HOURS[h] + STEP_H / 2); }
    });
    hrs.forEach((x, i) => { own[i].hours = Math.max(own[i].hours, x); });
    const r1 = (x: number) => Math.round(x * 10) / 10;
    sunHours.push(r1(sun)); shadeHours.push(r1(dark)); window.push(to > from ? [from, to] : null);
  }
  return {
    sunHours, shadeHours, window, of: panels.length,
    panels: own.map((x, i) => ({ i, hours: Math.round(x.hours * 10) / 10, lossPct: x.free > 0 ? Math.round((1 - x.got / x.free) * 1000) / 10 : 0 })).filter((x) => x.hours >= 0.1),
  };
}

const sumMonths = (ms: SeriesMonth[]) => ms.reduce((a, b) => ({ free: a.free + b.free, area: a.area + b.area, string: a.string + b.string, panel: a.panel + b.panel }), { free: 0, area: 0, string: 0, panel: 0 });
export const lostPct = (got: number, free: number) => (free > 0 ? Math.max(0, Math.round((1 - got / free) * 1000) / 10) : 0);
/** Year sums of a series year. */
export const seriesTotal = (y: Pick<SeriesYear, "months">) => sumMonths(y.months);
/** What panel-level electronics would leave of the loss, year and months (ShadeFacts.panelLevel). */
export function panelLevelOf(y: Pick<SeriesYear, "months">): PanelLevel {
  const t = sumMonths(y.months);
  return { yearPct: lostPct(t.panel, t.free), stringPct: lostPct(t.string, t.free), months: y.months.map((m) => lostPct(m.panel, m.free)) };
}

// ---------------------------------------------------------------- a stored estimate from before the string effect

const r1 = (x: number) => Math.round(x * 10) / 10, r2 = (x: number) => Math.round(x * 100) / 100, r3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * Puts the electrical effect of shade on a stored estimate that holds only the light lost to shade (no re-processing):
 * the DC power of each half hour on its clear and cloudy days × the factor. Unchanged when it already has it, or when
 * it has no half-hourly DC days or loss chain (older models: they are processed again).
 */
export function withSeries(e: EnergyEstimate, series: SeriesInfo, shade?: ShadeFacts): EnergyEstimate {
  const chain = e.lossChain;
  if (e.series || !chain?.length || !e.profileClearDc?.length || !e.profileCloudyDc?.length || e.months.some((m) => m.eArray === undefined)) return e;
  const kc = (m: number, h: number) => factorAt(series.k, "clear", m, h), kk = (m: number, h: number) => factorAt(series.k, "cloudy", m, h);
  const dayW: { c: number; k: number }[] = [];
  const months = e.months.map((m, i) => {
    const clear = e.profileClearDc![i] ?? [], cloudy = e.profileCloudyDc![i] ?? [], days = m.days;
    const sum = (a: number[]) => a.reduce((s, x) => s + x, 0) * STEP_H;
    const mix = dayMixture(m.eArray! / days, sum(clear), sum(cloudy));
    dayW.push({ c: mix.wClear, k: mix.wCloudy });
    let before = 0, after = 0;
    clear.forEach((x, h) => { const a = x * mix.wClear, b = (cloudy[h] ?? 0) * mix.wCloudy; before += a + b; after += a * kc(i, h) + b * kk(i, h); });
    const f = before > 0 ? after / before : 1;
    if (f === 1) return m;
    const eArray = r1(m.eArray! * f), clean = r1(m.clean * f), yr = m.globInc !== undefined ? m.globInc / days : m.yr, ya = eArray / days, yf = clean / days;
    return { ...m, eArray, clean, dirty: r1(m.dirty * f), ya: r2(ya), yf: r2(yf), ...(yr !== undefined ? { lc: r2(yr - ya), ls: r2(ya - yf), pr: yr > 0 ? r3(yf / yr) : 0 } : {}) };
  });
  const tot = (f: (m: EnergyEstimate["months"][number]) => number, ms: EnergyEstimate["months"]) => ms.reduce((s, m) => s + f(m), 0);
  const was = tot((m) => m.clean, e.months), R = was > 0 ? tot((m) => m.clean, months) / was : 1;
  const at = <T extends number[][] | undefined>(p: T, f: (m: number, h: number) => number): T => (p ? p.map((row, m) => row.map((x, h) => (x ? r3(x * f(m, h)) : x))) : p) as T;
  // the average day's half hour: clear and cloudy days by their power then
  const avg = (m: number, h: number) => {
    const a = (e.profileClearDc![m]?.[h] ?? 0) * dayW[m].c, b = (e.profileCloudyDc![m]?.[h] ?? 0) * dayW[m].k;
    return a + b > 0 ? (a * kc(m, h) + b * kk(m, h)) / (a + b) : 1;
  };
  // the chain: one more step after the spectral one, everything behind it follows
  const values: Partial<Record<LossKey, number>> = {}, meta: NonNullable<Parameters<typeof chainFromValues>[1]> = {};
  const from = LOSS_ORDER.indexOf("shadeElec");
  let before = 0;
  for (const s of chain) {
    const late = LOSS_ORDER.indexOf(s.key) > from;
    values[s.key] = s.value * (late ? R : 1);
    if (!late) before = s.value;
    meta[s.key] = { source: s.source, note: s.note, label: s.label };
  }
  values.shadeElec = before * R;
  meta.shadeElec = SHADE_ELEC_META;
  const clean = e.annual.clean * R, a = e.assumptions;
  const globInc = tot((m) => m.globInc ?? 0, months), yr = globInc / 365, ya = tot((m) => m.eArray ?? 0, months) / 365, yf = clean / 365;
  return {
    ...e, months, series, ...(shade ? { shade } : {}),
    annual: { ...e.annual, clean: r1(clean), dirty: r1(tot((m) => m.dirty, months)), ...(e.annual.p90 !== undefined ? { p90: r1(clean * p90Factor(a?.uncertainty)) } : {}) },
    profile: at(e.profile, avg), profileClear: at(e.profileClear, kc), profileDc: at(e.profileDc, avg),
    profileClearDc: at(e.profileClearDc, kc), profileCloudyDc: at(e.profileCloudyDc, kk),
    performanceRatio: r3(e.performanceRatio * R),
    lossChain: chainFromValues(values, meta),
    ...(e.pxx ? { pxx: pxx(clean, a?.uncertainty) } : {}),
    ...(e.aging ? { aging: agingTable(clean, { degradationPctYr: a?.degradationPctYr }) } : {}),
    ...(e.normalized && globInc > 0 ? { normalized: { yr: r2(yr), ya: r2(ya), yf: r2(yf), lc: r2(yr - ya), ls: r2(ya - yf), pr: r3(yf / yr) } } : {}),
    method: e.method.replace("from the 3D model (direct and sky light),", "from the 3D model (direct and sky light) and its electrical effect on the strings (a usual stringing, until the electrical design is saved),"),
  };
}
export const SHADE_ELEC_META = { source: "ray-traced" as const, note: "Panels in a string carry one current: a shadow on one holds back the others or switches part of it out (three bypass diodes per panel)" };
